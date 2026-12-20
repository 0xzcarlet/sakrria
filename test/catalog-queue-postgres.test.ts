import test from 'node:test';
import a from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { migrate } from '../src/modules/catalog/postgres/migrate.js';
import { PostgresCrawlQueue } from '../src/modules/catalog/postgres/queue.repository.js';
import { PostgresCatalogRepository } from '../src/modules/catalog/postgres/catalog.repository.js';
import { SavedPagesBrowser } from '../src/modules/sources/saved-pages.browser.js';
import {
  SakuraCatalogSource,
  SAKURA_CATALOG_SOURCE,
} from '../src/modules/sources/sakuranovel/catalog.source.js';
import type { JobLease } from '../src/modules/catalog/queue.js';
import type { SyncResult } from '../src/modules/catalog/sync-state.js';
const result: SyncResult = {
  status: 'complete',
  discovered: 0,
  saved: 0,
  skipped: 0,
  added: 0,
  changed: 0,
  removed: 0,
  pending: 0,
  remaining: 0,
};
test(
  'PostgreSQL queue: concurrent claims, fencing every write, recovery, retry budget and source exclusion',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const schema = 'queue_test_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      max: 12,
      options: `-c search_path=${schema} -c timezone=UTC`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await migrate(pool);
    const queue = new PostgresCrawlQueue(pool);
    await queue.ensureSource(SAKURA_CATALOG_SOURCE);
    const url = 'https://sakuranovel.id/daftar-novel/';
    const settings = { limitChapters: 2, mode: 'crawl' };
    const run = await queue.start('sakuranovel', url, settings);
    await a.rejects(queue.start('sakuranovel', url, settings, true), /masih aktif/);
    const browser = await SavedPagesBrowser.openFiles(['examples/page title novel.html']);
    const source = new SakuraCatalogSource(browser);
    const snapshot = await source.discover(
      'https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/',
    );
    const urls = [
      snapshot.novel.source_url,
      ...Array.from({ length: 11 }, (_, i) => `https://sakuranovel.id/series/test-${i}/`),
    ];
    await queue.enqueue(run, [...urls, ...urls]);
    await queue.ready(run);
    a.equal((await queue.status(run.id))!.jobs.queued, 12);
    const leases = (await Promise.all(
      Array.from({ length: 6 }, (_, i) => queue.claim(run, `worker-${i + 1}`)),
    )) as JobLease[];
    a.equal(new Set(leases.map((l) => l.jobId)).size, 6);
    a.equal(new Set(leases.map((l) => l.url)).size, 6);
    const lease = leases.find((l) => l.url === snapshot.novel.source_url)!;
    const repo = new PostgresCatalogRepository(pool, lease);
    await repo.saveInventory(snapshot, null);
    await a.rejects(
      new PostgresCatalogRepository(pool).saveInventory(snapshot, null),
      /belum selesai/,
    );
    await queue.verification(lease, true);
    await queue.heartbeat(run);
    await queue.verification(lease, false);
    await queue.progress(lease, { saved: 0 });
    await a.rejects(queue.complete(run), /masih memiliki/);
    const ref = snapshot.chapters[0]!;
    const content = {
      title: 'Test',
      content_html: '<p>Test</p>',
      content_text: 'Test',
      content_hash: 'a'.repeat(64),
      source_published_at: null,
      source_updated_at: null,
      uploader_name: null,
      source_prev_url: null,
      source_next_url: null,
      images: [],
    };
    await repo.saveContent(snapshot.novel.id, ref, content);
    await repo.recordFailure(ref.id, 'Test marker');
    // Revoke ownership and prove all writes fence in their own transaction.
    await pool.query('UPDATE crawl_jobs SET lease_version=lease_version+1 WHERE id=$1', [
      lease.jobId,
    ]);
    for (const write of [
      () =>
        repo.saveInventory(snapshot, {
          id: 'b'.repeat(64),
          storage_key: `assets/${'b'.repeat(64)}.webp`,
          mime_type: 'image/webp',
          byte_size: 8,
          width: 1,
          height: 1,
          publication: {
            provider: 'r2',
            bucket: 'novel-covers',
            object_key: `covers/${'b'.repeat(64)}.webp`,
            public_url: `https://images.example.com/covers/${'b'.repeat(64)}.webp`,
          },
        }),
      () => repo.saveContent(snapshot.novel.id, ref, content),
      () => repo.recordFailure(ref.id, 'Must not commit'),
      () => queue.progress(lease, {}),
      () => queue.verification(lease, true),
      () => queue.finish(lease, result),
      () => queue.fail(lease, 'Must not commit', true),
    ])
      await a.rejects(write(), /Kepemilikan/);
    a.equal((await pool.query('SELECT count(*)::int AS n FROM asset_publications')).rows[0].n, 0);
    a.equal(
      (await pool.query('SELECT last_error FROM chapters WHERE id=$1', [ref.id])).rows[0]
        .last_error,
      'Test marker',
    );
    await queue.pause(run, 'Ctrl+C');
    a.equal((await pool.query('SELECT sum(failure_count)::int AS n FROM crawl_jobs')).rows[0].n, 0);
    await a.rejects(
      queue.start('sakuranovel', url, { ...settings, limitChapters: 3 }),
      /Opsi berbeda/,
    );
    // JSON object key order is irrelevant; worker count is intentionally not persisted in scope.
    const resumed = await queue.start('sakuranovel', url, { mode: 'crawl', limitChapters: 2 });
    a.equal(resumed.id, run.id);
    a.equal(resumed.discoveryComplete, true);
    await a.rejects(queue.heartbeat(run), /Kepemilikan/);
    const retry = (await queue.claim(resumed, 'worker-1'))!;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = attempt === 0 ? retry : (await queue.claim(resumed, 'worker-1'))!;
      a.equal(current.jobId, retry.jobId);
      await queue.fail(current, 'Tab closed', true);
      const state = (
        await pool.query(
          'SELECT state,available_at>clock_timestamp() AS delayed FROM crawl_jobs WHERE id=$1',
          [current.jobId],
        )
      ).rows[0];
      a.equal(state.state, attempt < 2 ? 'retry_wait' : 'failed');
      a.equal(state.delayed, true);
      await pool.query('UPDATE crawl_jobs SET available_at=clock_timestamp() WHERE id=$1', [
        current.jobId,
      ]);
    }
    const lost = (await queue.claim(resumed, 'worker-2'))!;
    await pool.query(
      "UPDATE crawl_jobs SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [lost.jobId],
    );
    await a.rejects(queue.heartbeat(resumed), /Kepemilikan/);
    await a.rejects(queue.claim(resumed, 'worker-3'), /Kepemilikan/);
    // Crash takeover increments failure only for interrupted leases and fences old leader.
    await pool.query(
      "UPDATE crawl_runs SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [resumed.id],
    );
    const takeover = await queue.start('sakuranovel', url, settings);
    a.notEqual(takeover.coordinatorId, resumed.coordinatorId);
    await a.rejects(queue.finish(lost, result), /Kepemilikan/);
    await a.rejects(queue.reserve(resumed, Date.now()), /Kepemilikan/);
    await queue.pause(takeover, 'stop');
    const replacement = await queue.start('sakuranovel', url, { mode: 'crawl' }, true);
    a.notEqual(replacement.id, run.id);
    a.equal((await queue.status(run.id))!.state, 'cancelled');
    await queue.enqueue(replacement, urls.slice(0, 4));
    await queue.ready(replacement);
    const jobs = (await Promise.all(
      Array.from({ length: 4 }, (_, i) => queue.claim(replacement, `worker-${i + 1}`)),
    )) as JobLease[];
    await Promise.all(
      jobs.map((job, i) =>
        queue.finish(job, {
          ...result,
          status: i === 0 ? 'unchanged' : i === 1 ? 'partial' : 'complete',
        }),
      ),
    );
    a.equal(await queue.outstanding(replacement), 0);
    await queue.complete(replacement);
    const status = (await queue.status(replacement.id))!;
    a.equal(status.state, 'partial');
    a.deepEqual(status.jobs, { done: 2, partial: 1, unchanged: 1 });
    a.equal(status.progress.length, 4);
    // A terminal run releases the per-source coordinator constraint.
    const next = await queue.start('sakuranovel', url, {});
    await queue.pause(next, 'test complete');
    const beforeClean = (await pool.query('SELECT count(*)::int AS n FROM chapters')).rows[0].n;
    const cleaned = await queue.cleanSession('sakuranovel');
    a.equal(cleaned!.runId, next.id);
    a.equal((await queue.status(next.id))!.state, 'cancelled');
    a.equal((await pool.query('SELECT count(*)::int AS n FROM chapters')).rows[0].n, beforeClean);
    a.equal(await queue.cleanSession('sakuranovel'), null);
    const fresh = await queue.start('sakuranovel', url, { mode: 'empty' });
    await queue.enqueue(fresh, [snapshot.novel.source_url]);
    await queue.ready(fresh);
    const freshLease = (await queue.claim(fresh, 'worker-clean'))!;
    await a.rejects(queue.cleanSession('sakuranovel'), /Coordinator masih aktif/);
    await pool.query(
      "UPDATE crawl_runs SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [fresh.id],
    );
    a.deepEqual(await queue.cleanSession('sakuranovel'), { runId: fresh.id, cancelledJobs: 1 });
    a.equal((await queue.status(fresh.id))!.jobs.cancelled, 1);
    await a.rejects(queue.progress(freshLease, {}), /Kepemilikan/);
    const afterClean = await queue.start('sakuranovel', url, { mode: 'sync', different: true });
    await queue.pause(afterClean, 'test complete');
    await queue.cleanSession('sakuranovel');
    const resumeSettings = { mode: 'crawl', storage: '/tmp/resume-fixture', limitChapters: 2 };
    const savedRun = await queue.start('sakuranovel', url, resumeSettings);
    await queue.enqueue(savedRun, urls.slice(0, 2));
    await queue.ready(savedRun);
    await queue.finish((await queue.claim(savedRun, 'worker-1'))!, result);
    await queue.fail((await queue.claim(savedRun, 'worker-2'))!, 'Parser fixture', false);
    await queue.complete(savedRun);
    await a.rejects(queue.resumePrevious('sakuranovel', 'crawl', '/wrong-storage'), /storage-dir/);
    const continued = await queue.resumePrevious('sakuranovel', 'crawl', '/tmp/resume-fixture');
    a.equal(continued.run.id, savedRun.id);
    a.equal(continued.run.discoveryComplete, true);
    a.deepEqual(continued.settings, resumeSettings);
    a.equal(continued.url, url);
    a.deepEqual((await queue.status(savedRun.id))!.jobs, { done: 1, queued: 1 });
    await a.rejects(
      queue.resumePrevious('sakuranovel', 'crawl', '/tmp/resume-fixture'),
      /masih aktif/,
    );
    await queue.pause(continued.run, 'test complete');
  },
);

test(
  'compiled CLI dispatches five concurrent Chrome requests, stores ten chapters and skips them on six-worker crawl',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120000 },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { readFile, mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const net = await import('node:net');
    const { frame, FrameDecoder } = await import('../src/modules/browser/extension/protocol.js');
    const { bridgePath } = await import('../src/modules/browser/extension/transport.js');
    const { temp } = await import('./helpers.js');
    const root = await temp(t),
      admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const schema = 'pool_cli_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await migrate(pool);
    const home = join(root, 'bridge');
    await mkdir(home);
    const token = 'd'.repeat(64);
    await writeFile(join(home, 'extension-token'), token);
    const separator = process.env.TEST_DATABASE_URL!.includes('?') ? '&' : '?';
    const connection =
      process.env.TEST_DATABASE_URL +
      separator +
      'options=' +
      encodeURIComponent(`-c search_path=${schema}`);
    const novels = Array.from({ length: 5 }, (_, i) => `https://sakuranovel.id/series/pool-${i}/`);
    const cover = await readFile('examples/page title novel_files/tang.jpg');
    const chapters = new Map<string, string>();
    const pages = new Map<string, string>([
      [
        'https://sakuranovel.id/daftar-novel/',
        `<main><h1>Novel List</h1><div class="novellist"><nav class="novellist-nav"><a href="#P">P</a></nav></div><div class="novellist-blc"><ul>${novels.map((url, i) => `<li><a class="series" href="${url}">Pool ${i}</a></li>`).join('')}</ul></div></main>`,
      ],
    ]);
    for (const [i, url] of novels.entries()) {
      const refs = [1, 2].map((n) => `https://sakuranovel.id/pool-${i}-chapter-${n}/`);
      pages.set(
        url,
        `<html lang="id"><link rel="canonical" href="${url}"><div class="series-title"><h2>Pool ${i}</h2></div><div class="series-thumb"><img src="https://sakuranovel.id/cover-${i}.jpg"></div><ul class="series-infolist"><li><b>Author</b><span>Test author</span></li><li><b>Published</b><span>2025</span></li></ul><div class="series-synops"><p>Synthetic synopsis ${i}.</p></div><div class="series-genres"><a href="https://sakuranovel.id/genre/action/">Action</a></div><div class="series-chapter">Chapter List<ul class="series-chapterlists">${refs.map((ref, j) => `<li><a href="${ref}">Chapter ${j + 1}<span class="date">01/01/2025</span></a></li>`).join('')}</ul></div></html>`,
      );
      refs.forEach((ref, j) => {
        chapters.set(ref, url);
        pages.set(
          ref,
          `<link rel="canonical" href="${ref}"><meta property="article:published_time" content="2025-01-01T00:00:00Z"><h2 class="title-chapter">Chapter ${j + 1}</h2><div id="chapter-content"><p>Synthetic narrative for novel ${i}, chapter ${j + 1}.</p><img src="https://pbs.twimg.com/never-fetch.png"></div>`,
        );
      });
    }
    const exercise = async (workers: number, empty = false) => {
      const child = spawn(
        process.execPath,
        [
          'dist/cli.js',
          empty ? 'catalog:sync-empty' : 'catalog:crawl',
          '--workers',
          String(workers),
          ...(empty ? [] : ['--limit-novels', '5']),
          '--limit-chapters',
          '2',
          '--data-dir',
          home,
          '--storage-dir',
          root,
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: connection,
            DATABASE_SSL: 'disable',
            PGPOOL_MAX: '10',
            CATALOG_MAX_WORKERS: '8',
            CATALOG_MAX_CONCURRENT_REQUESTS: String(workers),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '',
        errors = '',
        peer: import('node:net').Socket | undefined;
      const decoder = new FrameDecoder(),
        assignments = new Map<string, any>(),
        visited: string[] = [],
        assets: string[] = [];
      let initialized = 0;
      const firstRequests: Array<() => void> = [];
      let batchReleased = false;
      let batchTimer: ReturnType<typeof setTimeout> | undefined;
      const releaseBatch = () => {
        batchReleased = true;
        clearTimeout(batchTimer);
        for (const reply of firstRequests) reply();
      };
      child.stderr.on('data', (c) => {
        errors += c;
      });
      child.stdout.on('data', (c) => {
        output += c;
        if (peer || !output.includes('[CONNECT]')) return;
        peer = net.createConnection(bridgePath(home));
        peer.on('error', () => child.kill('SIGTERM'));
        peer.on('connect', () => peer!.write(frame({ type: 'hello', token })));
        peer.on('data', (chunk) => {
          for (const raw of decoder.push(chunk)) {
            const m = raw as any;
            if (!m.id) continue;
            let response: any = {};
            if (m.method === 'ping') response = { capabilities: ['worker-pool-v1'] };
            else if (m.method === 'workers:init') {
              a.equal(m.params.count, workers);
              a.equal(m.params.limit, 8);
              initialized++;
            } else if (m.method === 'worker:assign') {
              a.ok(!assignments.has(m.params.workerId));
              assignments.set(m.params.workerId, m.params);
            } else if (m.method === 'worker:release' || m.method === 'worker:cancel')
              assignments.delete(m.params.workerId);
            else if (m.method === 'navigate') {
              const url = m.params.url;
              if (m.workerId) {
                a.deepEqual(assignments.get(m.workerId), {
                  workerId: m.workerId,
                  jobId: m.jobId,
                  leaseVersion: m.leaseVersion,
                });
              } else a.equal(url, 'https://sakuranovel.id/daftar-novel/');
              a.ok(pages.has(url));
              visited.push(url);
              response = { url, html: pages.get(url) };
            } else if (m.method === 'asset') {
              assets.push(m.params.url);
              a.match(m.params.url, /\/cover-\d.jpg$/);
              response = { base64: cover.toString('base64'), mime: 'image/jpeg' };
            }
            const reply = () =>
              peer!.write(
                frame({
                  id: m.id,
                  workerId: m.workerId,
                  jobId: m.jobId,
                  leaseVersion: m.leaseVersion,
                  ok: true,
                  result: response,
                }),
              );
            if (!batchReleased && m.method === 'navigate' && m.workerId) {
              firstRequests.push(reply);
              if (firstRequests.length === 1) batchTimer = setTimeout(releaseBatch, 2000);
              if (firstRequests.length === Math.min(workers, 5)) releaseBatch();
            } else reply();
          }
        });
      });
      const timer = setTimeout(() => child.kill('SIGTERM'), 90000);
      try {
        const exit = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', resolve);
        });
        a.equal(exit, 0, errors + output);
        a.equal(initialized, 1);
        a.equal(
          firstRequests.length,
          Math.min(workers, 5),
          'All workers must send a request before any response is released',
        );
        a.match(output, /\[DONE\]/);
        return { visited, assets, output };
      } finally {
        clearTimeout(timer);
        clearTimeout(batchTimer);
        peer?.destroy();
        child.kill();
      }
    };
    const first = await exercise(5);
    a.equal(first.visited.filter((u) => chapters.has(u)).length, 10);
    a.equal(first.assets.length, 5);
    for (const url of novels)
      a.deepEqual(
        first.visited.filter((u) => chapters.get(u) === url),
        [...chapters].filter(([, owner]) => owner === url).map(([u]) => u),
      );
    const counts = (
      await pool.query(
        "SELECT (SELECT count(*)::int FROM novels) novels,(SELECT count(*)::int FROM chapters WHERE content_status='complete') complete,(SELECT count(*)::int FROM assets) covers,(SELECT count(*)::int FROM chapter_assets) illustrations",
      )
    ).rows[0];
    a.deepEqual(counts, { novels: 5, complete: 10, covers: 1, illustrations: 0 });
    a.equal(
      (await pool.query('SELECT count(*)::int AS n FROM novels WHERE cover_asset_id IS NOT NULL'))
        .rows[0].n,
      5,
    );
    a.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM chapters WHERE source_published_at IS NOT NULL',
        )
      ).rows[0].n,
      10,
    );
    const second = await exercise(6);
    a.equal(second.visited.filter((u) => chapters.has(u)).length, 0);
    a.equal(second.assets.length, 0);
    a.equal(
      (await pool.query("SELECT count(*)::int AS n FROM crawl_jobs WHERE state='unchanged'"))
        .rows[0].n,
      5,
    );
    // Repair persisted URLs directly: one empty chapter per title, complete siblings untouched.
    await pool.query(`UPDATE chapters SET content_status='pending',content_html=NULL,
      content_text=NULL,content_hash=NULL,content_scraped_at=NULL WHERE raw_index=0`);
    const repaired = await exercise(3, true);
    a.equal(repaired.visited.length, 5);
    a.ok(repaired.visited.every((u) => chapters.has(u)));
    a.equal(repaired.assets.length, 0);
    a.match(repaired.output, /\[EMPTY\] 5 judul \| sisa 5 chapter kosong/);
    a.match(repaired.output, /\[TOTAL\] sisa 0 chapter kosong/);
    a.equal(
      (await pool.query("SELECT count(*)::int AS n FROM chapters WHERE content_status='complete'"))
        .rows[0].n,
      10,
    );
  },
);

test(
  'npm Ctrl+C repeated during cleanup pauses active jobs and immediately resumes the same run',
  { skip: !process.env.TEST_DATABASE_URL || process.platform === 'win32', timeout: 30000 },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const net = await import('node:net');
    const { frame, FrameDecoder } = await import('../src/modules/browser/extension/protocol.js');
    const { bridgePath } = await import('../src/modules/browser/extension/transport.js');
    const { temp } = await import('./helpers.js');
    const root = await temp(t),
      home = join(root, 'bridge');
    await mkdir(home);
    const token = 'c'.repeat(64);
    await writeFile(join(home, 'extension-token'), token);
    const schema = 'signal_test_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await migrate(pool);
    const separator = process.env.TEST_DATABASE_URL!.includes('?') ? '&' : '?';
    const connection =
      process.env.TEST_DATABASE_URL +
      separator +
      'options=' +
      encodeURIComponent(`-c search_path=${schema}`);
    const signals = (pid: number, signal: NodeJS.Signals) => {
      try {
        process.kill(-pid, signal);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    };
    const launch = () =>
      spawn(
        'npm',
        ['run', 'catalog:crawl', '--', '--workers', '2', '--data-dir', home, '--storage-dir', root],
        {
          detached: true,
          env: {
            ...process.env,
            DATABASE_URL: connection,
            DATABASE_SSL: 'disable',
            PGPOOL_MAX: '4',
            CATALOG_MAX_WORKERS: '2',
            CATALOG_MAX_CONCURRENT_REQUESTS: '2',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    const first = launch();
    let peer: import('node:net').Socket | undefined,
      output = '',
      errors = '',
      blocked = 0;
    let shutdown: Promise<void> | undefined;
    const stopRepeatedly = async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT id FROM crawl_runs WHERE state='running' FOR SHARE");
        signals(first.pid!, 'SIGINT');
        await new Promise((r) => setTimeout(r, 30));
        signals(first.pid!, 'SIGINT');
        await new Promise((r) => setTimeout(r, 120));
        await client.query('COMMIT');
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    };
    const decoder = new FrameDecoder();
    first.stderr.on('data', (chunk) => {
      errors += chunk;
    });
    first.stdout.on('data', (chunk) => {
      output += chunk;
      if (peer || !output.includes('[CONNECT]')) return;
      peer = net.createConnection(bridgePath(home));
      peer.on('error', () => {});
      peer.on('connect', () => peer!.write(frame({ type: 'hello', token })));
      peer.on('data', (chunk) => {
        for (const raw of decoder.push(chunk)) {
          const m = raw as any;
          if (!m.id) continue;
          if (m.method === 'navigate' && m.workerId) {
            if (++blocked === 2) shutdown = stopRepeatedly();
            continue;
          }
          const result =
            m.method === 'ping'
              ? { capabilities: ['worker-pool-v1'] }
              : m.method === 'navigate'
                ? {
                    url: m.params.url,
                    html: '<main><h1>Novel List</h1><div class="novellist"><nav class="novellist-nav"><a href="#T">T</a></nav></div><div class="novellist-blc"><ul><li><a class="series" href="https://sakuranovel.id/series/test-a/">A</a></li><li><a class="series" href="https://sakuranovel.id/series/test-b/">B</a></li></ul></div></main>',
                  }
                : {};
          peer!.write(
            frame({
              id: m.id,
              workerId: m.workerId,
              jobId: m.jobId,
              leaseVersion: m.leaseVersion,
              ok: true,
              result,
            }),
          );
        }
      });
    });
    const timer = setTimeout(() => signals(first.pid!, 'SIGKILL'), 15000);
    try {
      await new Promise<void>((resolve, reject) => {
        first.once('error', reject);
        first.once('close', () => resolve());
      });
      await shutdown;
      a.equal(blocked, 2, output + errors);
      a.match(output, /\[STOP\]/);
      const run = (await pool.query('SELECT id,state,coordinator_id,leased_until FROM crawl_runs'))
        .rows[0];
      a.equal(run.state, 'paused', output + errors);
      a.equal(run.coordinator_id, null);
      a.equal(run.leased_until, null);
      a.deepEqual(
        (
          await pool.query(
            'SELECT state,failure_count,count(*)::int AS n FROM crawl_jobs GROUP BY state,failure_count',
          )
        ).rows,
        [{ state: 'queued', failure_count: 0, n: 2 }],
      );
      // A new CLI must reach the connector immediately, without waiting for the 120-second lease.
      const resumed = launch();
      let nextOutput = '',
        nextErrors = '',
        interrupted = false;
      const timeout = setTimeout(() => signals(resumed.pid!, 'SIGKILL'), 10000);
      try {
        resumed.stderr.on('data', (chunk) => {
          nextErrors += chunk;
        });
        resumed.stdout.on('data', (chunk) => {
          nextOutput += chunk;
          if (!interrupted && nextOutput.includes('[CONNECT]')) {
            interrupted = true;
            signals(resumed.pid!, 'SIGINT');
          }
        });
        await new Promise<void>((resolve, reject) => {
          resumed.once('error', reject);
          resumed.once('close', () => resolve());
        });
        a.equal(interrupted, true, nextOutput + nextErrors);
        a.doesNotMatch(nextErrors, /masih aktif/);
        const after = (await pool.query('SELECT id,state FROM crawl_runs')).rows;
        a.deepEqual(after, [{ id: run.id, state: 'paused' }]);
      } finally {
        clearTimeout(timeout);
        signals(resumed.pid!, 'SIGKILL');
      }
    } finally {
      clearTimeout(timer);
      peer?.destroy();
      signals(first.pid!, 'SIGKILL');
    }
  },
);
