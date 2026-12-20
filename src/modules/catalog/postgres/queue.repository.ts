import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { CrawlQueue, RunHandle, JobLease, QueueStatus } from '../queue.js';
import { LEASE_SECONDS } from '../queue.js';
import type { SyncResult } from '../sync-state.js';
import type { CatalogSourceDefinition } from '../models.js';
import { assert } from '../../../shared/errors.js';
import { transaction } from './database.js';
import { guardRun, guardJob, LeaseLostError } from './job-guard.js';
export class PostgresCrawlQueue implements CrawlQueue {
  constructor(private readonly pool: Pool) {}
  async ensureSource(source: CatalogSourceDefinition) {
    await transaction(this.pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1),3)', [source.id]);
      const old = (await c.query('SELECT base_url FROM sources WHERE id=$1', [source.id])).rows[0];
      assert(
        !old || old.base_url === source.base_url,
        'ID sumber sudah digunakan oleh situs berbeda.',
        3,
      );
      await c.query(
        'INSERT INTO sources(id,name,base_url) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name',
        [source.id, source.name, source.base_url],
      );
    });
  }
  async cleanSession(sourceId: string): Promise<{ runId: string; cancelledJobs: number } | null> {
    return transaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),3)', [sourceId]);
      const run = (
        await client.query(
          "SELECT id,leased_until>clock_timestamp() AS alive FROM crawl_runs WHERE source_id=$1 AND state IN('discovering','running','paused') FOR UPDATE",
          [sourceId],
        )
      ).rows[0];
      if (!run) return null;
      assert(
        !run.alive,
        'Coordinator masih aktif. Hentikan proses dengan Ctrl+C, lalu ulangi clean-session. Jika proses crash, tunggu lease kedaluwarsa (maksimal 120 detik).',
        2,
      );
      const jobs = await client.query(
        "UPDATE crawl_jobs SET state='cancelled',lease_version=lease_version+1,leased_until=NULL,worker_id=NULL,finished_at=clock_timestamp() WHERE run_id=$1 AND state IN('queued','running','waiting_verification','retry_wait')",
        [run.id],
      );
      await client.query(
        "UPDATE crawl_runs SET state='cancelled',coordinator_id=NULL,leased_until=NULL,finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [run.id],
      );
      return { runId: run.id, cancelledJobs: jobs.rowCount ?? 0 };
    });
  }
  async resumePrevious(sourceId: string, mode: string, storage: string) {
    return transaction(this.pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1),3)', [sourceId]);
      const active = (
        await c.query(
          "SELECT * FROM crawl_runs WHERE source_id=$1 AND state IN('discovering','running','paused') FOR UPDATE",
          [sourceId],
        )
      ).rows[0];
      const old =
        active ??
        (
          await c.query(
            "SELECT * FROM crawl_runs WHERE source_id=$1 AND options->>'mode'=$2 AND state IN('partial','with_errors') ORDER BY started_at DESC LIMIT 1 FOR UPDATE",
            [sourceId, mode],
          )
        ).rows[0];
      assert(old, 'Tidak ada sesi yang bisa dilanjutkan untuk command ini.', 2);
      assert(
        old.options.mode === mode,
        'Sesi aktif memakai command lain. Lanjutkan command sesi tersebut.',
        2,
      );
      assert(
        old.options.storage === storage,
        'Gunakan --storage-dir yang sama dengan sesi sebelumnya.',
        2,
      );
      assert(
        !old.leased_until || new Date(old.leased_until).getTime() <= Date.now(),
        'Coordinator masih aktif. Hentikan proses lama atau tunggu lease kedaluwarsa.',
        2,
      );
      const coordinatorId = randomUUID();
      await c.query(
        "UPDATE crawl_jobs SET state='queued',worker_id=NULL,lease_version=lease_version+1,leased_until=NULL,available_at=clock_timestamp(),failure_count=0,finished_at=NULL WHERE run_id=$1 AND state IN('running','waiting_verification','retry_wait','failed','partial')",
        [old.id],
      );
      await c.query(
        "UPDATE crawl_runs SET coordinator_id=$2,leased_until=clock_timestamp()+$3*interval '1 second',state=CASE WHEN discovery_complete THEN 'running' ELSE 'discovering' END,finished_at=NULL,last_error=NULL,updated_at=clock_timestamp() WHERE id=$1",
        [old.id, coordinatorId, LEASE_SECONDS],
      );
      return {
        run: {
          id: old.id,
          coordinatorId,
          sourceId,
          discoveryComplete: old.discovery_complete,
          nextRequestAt: old.next_request_at ? new Date(old.next_request_at).getTime() : 0,
        },
        url: old.start_url as string,
        settings: old.options as Record<string, unknown>,
      };
    });
  }
  async start(
    sourceId: string,
    startUrl: string,
    options: Record<string, unknown>,
    newRun = false,
  ): Promise<RunHandle> {
    return transaction(this.pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1),3)', [sourceId]);
      const old = (
        await c.query(
          "SELECT *,options=$2::jsonb AS matches,leased_until>clock_timestamp() AS alive FROM crawl_runs WHERE source_id=$1 AND state IN('discovering','running','paused') FOR UPDATE",
          [sourceId, JSON.stringify(options)],
        )
      ).rows[0];
      assert(
        !old?.alive,
        'Coordinator sumber ini masih aktif. Hentikan proses tersebut atau tunggu lease kedaluwarsa.',
        2,
      );
      const coordinatorId = randomUUID();
      if (old && newRun) {
        await c.query(
          "UPDATE crawl_jobs SET state='cancelled',lease_version=lease_version+1,leased_until=NULL,worker_id=NULL WHERE run_id=$1 AND state IN('queued','running','waiting_verification','retry_wait')",
          [old.id],
        );
        await c.query(
          "UPDATE crawl_runs SET state='cancelled',coordinator_id=NULL,leased_until=NULL,finished_at=clock_timestamp() WHERE id=$1",
          [old.id],
        );
      } else if (old) {
        assert(
          old.start_url === startUrl && old.matches,
          'Opsi berbeda dari run belum selesai. Gunakan opsi semula, --new-run, atau jalankan npm run catalog:clean-session.',
          2,
        );
        await c.query(
          "UPDATE crawl_jobs SET state=CASE WHEN failure_count+CASE WHEN $2 THEN 1 ELSE 0 END>=3 THEN 'failed' WHEN $2 THEN 'retry_wait' ELSE 'queued' END,available_at=CASE WHEN $2 THEN clock_timestamp()+CASE WHEN failure_count=0 THEN interval '30 seconds' ELSE interval '120 seconds' END ELSE available_at END,failure_count=failure_count+CASE WHEN $2 THEN 1 ELSE 0 END,lease_version=lease_version+1,worker_id=NULL,leased_until=NULL WHERE run_id=$1 AND state IN('running','waiting_verification')",
          [old.id, old.state !== 'paused'],
        );
        await c.query(
          "UPDATE crawl_runs SET coordinator_id=$2,leased_until=clock_timestamp()+$3*interval '1 second',state=CASE WHEN discovery_complete THEN 'running' ELSE 'discovering' END,last_error=NULL,updated_at=clock_timestamp() WHERE id=$1",
          [old.id, coordinatorId, LEASE_SECONDS],
        );
        return {
          id: old.id,
          coordinatorId,
          sourceId,
          discoveryComplete: old.discovery_complete,
          nextRequestAt: old.next_request_at ? new Date(old.next_request_at).getTime() : 0,
        };
      }
      const id = randomUUID();
      await c.query(
        "INSERT INTO crawl_runs(id,source_id,start_url,options,state,coordinator_id,leased_until) VALUES($1,$2,$3,$4,'discovering',$5,clock_timestamp()+$6*interval '1 second')",
        [id, sourceId, startUrl, JSON.stringify(options), coordinatorId, LEASE_SECONDS],
      );
      return { id, coordinatorId, sourceId, discoveryComplete: false, nextRequestAt: 0 };
    });
  }
  async enqueue(run: RunHandle, urls: string[]) {
    await transaction(this.pool, async (c) => {
      await guardRun(c, run);
      const offset = Number(
        (
          await c.query('SELECT coalesce(max(ordinal),-1)+1 AS n FROM crawl_jobs WHERE run_id=$1', [
            run.id,
          ])
        ).rows[0].n,
      );
      for (const [i, url] of urls.entries())
        await c.query(
          'INSERT INTO crawl_jobs(id,run_id,source_id,novel_url,ordinal) VALUES($1,$2,$3,$4,$5) ON CONFLICT(run_id,source_id,novel_url) DO NOTHING',
          [randomUUID(), run.id, run.sourceId, url, offset + i],
        );
    });
  }
  async ready(run: RunHandle) {
    await transaction(this.pool, async (c) => {
      await guardRun(c, run);
      await c.query(
        "UPDATE crawl_runs SET discovery_complete=true,state='running',updated_at=clock_timestamp() WHERE id=$1",
        [run.id],
      );
    });
    run.discoveryComplete = true;
  }
  async heartbeat(run: RunHandle) {
    await transaction(this.pool, async (c) => {
      const renewed = await c.query(
        "UPDATE crawl_runs SET leased_until=clock_timestamp()+$3*interval '1 second',updated_at=clock_timestamp() WHERE id=$1 AND coordinator_id=$2 AND leased_until>clock_timestamp() AND state IN('running','discovering') RETURNING id",
        [run.id, run.coordinatorId, LEASE_SECONDS],
      );
      if (!renewed.rowCount) throw new LeaseLostError();
      const expired = await c.query(
        "SELECT id FROM crawl_jobs WHERE run_id=$1 AND state IN('running','waiting_verification') AND leased_until<=clock_timestamp() LIMIT 1",
        [run.id],
      );
      if (expired.rowCount) throw new LeaseLostError();
      await c.query(
        "UPDATE crawl_jobs SET leased_until=clock_timestamp()+$2*interval '1 second',heartbeat_at=clock_timestamp() WHERE run_id=$1 AND state IN('running','waiting_verification') AND leased_until>clock_timestamp()",
        [run.id, LEASE_SECONDS],
      );
    });
  }
  async claim(run: RunHandle, workerId: string): Promise<JobLease | null> {
    return transaction(this.pool, async (c) => {
      await guardRun(c, run);
      const expired = await c.query(
        "SELECT id FROM crawl_jobs WHERE run_id=$1 AND state IN('running','waiting_verification') AND leased_until<=clock_timestamp() LIMIT 1",
        [run.id],
      );
      if (expired.rowCount) throw new LeaseLostError();
      const job = (
        await c.query(
          "SELECT id FROM crawl_jobs WHERE run_id=$1 AND state IN('queued','retry_wait') AND available_at<=clock_timestamp() ORDER BY ordinal FOR UPDATE SKIP LOCKED LIMIT 1",
          [run.id],
        )
      ).rows[0];
      if (!job) return null;
      const updated = (
        await c.query(
          "UPDATE crawl_jobs SET state='running',worker_id=$2,lease_version=lease_version+1,leased_until=clock_timestamp()+$3*interval '1 second',heartbeat_at=clock_timestamp(),started_at=coalesce(started_at,clock_timestamp()),last_error=NULL WHERE id=$1 RETURNING novel_url,lease_version",
          [job.id, workerId, LEASE_SECONDS],
        )
      ).rows[0];
      return {
        runId: run.id,
        coordinatorId: run.coordinatorId,
        jobId: job.id,
        workerId,
        version: String(updated.lease_version),
        url: updated.novel_url,
      };
    });
  }
  async progress(lease: JobLease, progress: unknown) {
    await transaction(this.pool, async (c) => {
      await guardJob(c, lease);
      await c.query('UPDATE crawl_jobs SET progress=$2 WHERE id=$1', [
        lease.jobId,
        JSON.stringify(progress),
      ]);
    });
  }
  async verification(lease: JobLease, waiting: boolean) {
    await transaction(this.pool, async (c) => {
      await guardJob(c, lease);
      await c.query('UPDATE crawl_jobs SET state=$2 WHERE id=$1', [
        lease.jobId,
        waiting ? 'waiting_verification' : 'running',
      ]);
    });
  }
  async finish(lease: JobLease, result: SyncResult) {
    await transaction(this.pool, async (c) => {
      await guardJob(c, lease);
      const status = result.status === 'complete' ? 'done' : result.status;
      await c.query(
        'UPDATE crawl_jobs SET state=$2,progress=$3,worker_id=NULL,leased_until=NULL,finished_at=clock_timestamp() WHERE id=$1',
        [lease.jobId, status, JSON.stringify(result)],
      );
    });
  }
  async fail(lease: JobLease, message: string, retry: boolean) {
    await transaction(this.pool, async (c) => {
      await guardJob(c, lease);
      await c.query(
        "UPDATE crawl_jobs SET failure_count=failure_count+1,state=CASE WHEN $3 AND failure_count+1<3 THEN 'retry_wait' ELSE 'failed' END,available_at=clock_timestamp()+CASE WHEN failure_count=0 THEN interval '30 seconds' ELSE interval '120 seconds' END,last_error=$2,worker_id=NULL,leased_until=NULL,finished_at=CASE WHEN NOT $3 OR failure_count+1>=3 THEN clock_timestamp() ELSE NULL END WHERE id=$1",
        [lease.jobId, [...message].slice(0, 1024).join(''), retry],
      );
    });
  }
  async outstanding(run: RunHandle) {
    return Number(
      (
        await this.pool.query(
          "SELECT count(*) AS n FROM crawl_jobs WHERE run_id=$1 AND state IN('queued','running','waiting_verification','retry_wait')",
          [run.id],
        )
      ).rows[0].n,
    );
  }
  async pause(run: RunHandle, message: string) {
    await transaction(this.pool, async (c) => {
      const r = await c.query(
        'SELECT id FROM crawl_runs WHERE id=$1 AND coordinator_id=$2 FOR UPDATE',
        [run.id, run.coordinatorId],
      );
      if (!r.rowCount) return;
      await c.query(
        "UPDATE crawl_jobs SET state='queued',worker_id=NULL,lease_version=lease_version+1,leased_until=NULL WHERE run_id=$1 AND state IN('running','waiting_verification')",
        [run.id],
      );
      await c.query(
        "UPDATE crawl_runs SET state='paused',coordinator_id=NULL,leased_until=NULL,last_error=$2,updated_at=clock_timestamp() WHERE id=$1",
        [run.id, [...message].slice(0, 1024).join('')],
      );
    });
  }
  async complete(run: RunHandle) {
    await transaction(this.pool, async (c) => {
      await guardRun(c, run);
      const pending = await c.query(
        "SELECT id FROM crawl_jobs WHERE run_id=$1 AND state IN('queued','running','waiting_verification','retry_wait') LIMIT 1",
        [run.id],
      );
      assert(!pending.rowCount, 'Run masih memiliki pekerjaan aktif.', 3);
      await c.query(
        "UPDATE crawl_runs SET state=CASE WHEN EXISTS(SELECT 1 FROM crawl_jobs WHERE run_id=$1 AND state='failed') THEN 'with_errors' WHEN (options->>'limitNovels') IS NOT NULL OR EXISTS(SELECT 1 FROM crawl_jobs WHERE run_id=$1 AND state='partial') THEN 'partial' ELSE 'complete' END,coordinator_id=NULL,leased_until=NULL,finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [run.id],
      );
    });
  }
  async reserve(run: RunHandle, nextAt: number) {
    await transaction(this.pool, async (c) => {
      await guardRun(c, run);
      await c.query(
        'UPDATE crawl_runs SET next_request_at=greatest(next_request_at,$2::timestamptz) WHERE id=$1',
        [run.id, new Date(nextAt)],
      );
    });
  }
  async status(runId?: string): Promise<QueueStatus | null> {
    return transaction(this.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const run = (
        await client.query(
          runId
            ? 'SELECT id,state,started_at,finished_at,options,last_error FROM crawl_runs WHERE id=$1'
            : 'SELECT id,state,started_at,finished_at,options,last_error FROM crawl_runs ORDER BY started_at DESC LIMIT 1',
          runId ? [runId] : [],
        )
      ).rows[0];
      if (!run) return null;
      const groups = (
        await client.query(
          'SELECT state,count(*)::int AS n FROM crawl_jobs WHERE run_id=$1 GROUP BY state',
          [run.id],
        )
      ).rows;
      const progress = (
        await client.query(
          'SELECT id,novel_url,worker_id,state,lease_version,progress,last_error FROM crawl_jobs WHERE run_id=$1 ORDER BY ordinal',
          [run.id],
        )
      ).rows;
      return { ...run, jobs: Object.fromEntries(groups.map((g) => [g.state, g.n])), progress };
    });
  }
}
