import type { PoolClient } from 'pg';
import type { JobLease, RunHandle } from '../queue.js';
import { AppError, assert } from '../../../shared/errors.js';
export class LeaseLostError extends AppError {
  constructor() {
    super('Kepemilikan job/coordinator sudah tidak berlaku.', 130);
  }
}
export async function guardRun(client: PoolClient, run: Pick<RunHandle, 'id' | 'coordinatorId'>) {
  const row = (
    await client.query(
      "SELECT id,leased_until>clock_timestamp() AS valid FROM crawl_runs WHERE id=$1 AND coordinator_id=$2 AND state IN('discovering','running') FOR SHARE",
      [run.id, run.coordinatorId],
    )
  ).rows[0];
  if (!row?.valid) throw new LeaseLostError();
}
export async function guardJob(client: PoolClient, lease: JobLease) {
  await guardRun(client, { id: lease.runId, coordinatorId: lease.coordinatorId });
  const row = (
    await client.query(
      "SELECT id,leased_until>clock_timestamp() AS valid FROM crawl_jobs WHERE id=$1 AND run_id=$2 AND worker_id=$3 AND lease_version=$4 AND state IN('running','waiting_verification') FOR UPDATE",
      [lease.jobId, lease.runId, lease.workerId, lease.version],
    )
  ).rows[0];
  if (!row?.valid) throw new LeaseLostError();
}
export async function guardStandalone(client: PoolClient, sourceId: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1),3)', [sourceId]);
  const row = await client.query(
    "SELECT id FROM crawl_runs WHERE source_id=$1 AND state IN('discovering','running','paused') LIMIT 1",
    [sourceId],
  );
  assert(
    !row.rowCount,
    'Ada run katalog belum selesai pada sumber ini. Resume crawl atau gunakan --new-run.',
    2,
  );
}
