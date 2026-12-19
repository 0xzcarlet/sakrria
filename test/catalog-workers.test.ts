import test from 'node:test';
import a from 'node:assert/strict';
import { workerConfiguration } from '../src/modules/catalog/worker-config.js';
import { SourceLimiter } from '../src/modules/browser/source-limiter.js';
import { CatalogWorkerPool } from '../src/modules/catalog/worker-pool.service.js';
import type { CrawlQueue, JobLease, QueueStatus } from '../src/modules/catalog/queue.js';
import type { SyncResult } from '../src/modules/catalog/sync-state.js';
import { AppError } from '../src/shared/errors.js';
const result: SyncResult = {
  status: 'complete',
  discovered: 2,
  saved: 2,
  skipped: 0,
  added: 2,
  changed: 0,
  removed: 0,
  pending: 0,
  remaining: 0,
};
test('worker limit comes from env, defaults to one and accepts more than five', () => {
  a.equal(workerConfiguration(undefined, {}).workers, 1);
  a.throws(() => workerConfiguration(2, {}), /CATALOG_MAX_WORKERS/);
  a.equal(workerConfiguration(6, { CATALOG_MAX_WORKERS: '8', PGPOOL_MAX: '8' }).workers, 6);
  a.throws(() => workerConfiguration(9, { CATALOG_MAX_WORKERS: '8', PGPOOL_MAX: '12' }));
  a.throws(
    () => workerConfiguration(6, { CATALOG_MAX_WORKERS: '8', PGPOOL_MAX: '7' }),
    /PGPOOL_MAX/,
  );
  for (const value of ['0', '-1', '1.2', 'no', '9007199254740992'])
    a.throws(() => workerConfiguration(1, { CATALOG_MAX_WORKERS: value }));
});
test('source limiter spaces all workers globally and honors shared cooldown and verification', async () => {
  let now = 100,
    waits = 0;
  const grants: number[] = [],
    reservations: number[] = [];
  const limiter = new SourceLimiter(
    3000,
    100,
    async (n) => {
      reservations.push(n);
    },
    undefined,
    () => now,
    async (ms) => {
      now += ms;
      waits++;
    },
  );
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      await limiter.permit();
      grants.push(now);
    }),
  );
  a.equal(grants.length, 6);
  a.deepEqual(
    reservations.map((n) => n - 3000),
    [100, 3100, 6100, 9100, 12100, 15100],
  );
  await limiter.cooldown(7000);
  await limiter.permit();
  a.equal(now, 22100);
  a.equal(reservations.length, 8);
  a.ok(waits > 0);
  let ticks = 0;
  const paused = new SourceLimiter(
    3000,
    0,
    undefined,
    undefined,
    () => now,
    async (ms) => {
      now += ms;
      if (++ticks === 3) paused.pause('worker-1', false);
    },
  );
  paused.pause('worker-1', true);
  await paused.permit();
  a.equal(ticks, 3);
  paused.close();
  await a.rejects(paused.permit(), /dibatalkan/);
});
test('cooldown arriving during persisted reservation cannot be overwritten', async () => {
  let now = 0,
    first = true;
  const limiter = new SourceLimiter(
    3000,
    0,
    async () => {
      if (first) {
        first = false;
        await limiter.cooldown(10000);
      }
    },
    undefined,
    () => now,
    async (ms) => {
      now += ms;
    },
  );
  await limiter.permit();
  a.equal(now, 10000);
});
test('worker coordinator runs concurrently, advances after failed/unchanged jobs and serializes reports', async () => {
  const urls = Array.from({ length: 12 }, (_, i) => `https://sakuranovel.id/series/title-${i}/`);
  const pending = [...urls],
    seen = new Set<string>();
  let active = 0,
    peak = 0,
    reporting = 0,
    finished = 0,
    failed = 0,
    completed = false;
  const state: QueueStatus = {
    id: 'run',
    state: 'running',
    started_at: '',
    finished_at: null,
    options: {},
    jobs: {},
    progress: [],
    last_error: null,
  };
  const queue = {
    enqueue: async () => {},
    ready: async () => {},
    heartbeat: async () => {},
    claim: async (_run: unknown, workerId: string) => {
      const url = pending.shift();
      if (!url) return null;
      a.ok(!seen.has(url));
      seen.add(url);
      active++;
      peak = Math.max(active, peak);
      return { runId: 'run', coordinatorId: 'owner', jobId: url, workerId, version: '1', url };
    },
    progress: async () => {},
    outstanding: async () => pending.length + active,
    finish: async () => {
      active--;
      finished++;
    },
    fail: async () => {
      active--;
      failed++;
    },
    complete: async () => {
      completed = true;
    },
    pause: async () => {
      a.fail('must not pause deterministic failure');
    },
    status: async () => state,
  } as unknown as CrawlQueue;
  const pool = new CatalogWorkerPool({
    queue,
    discover: async () => urls,
    log: () => {},
    persist: async () => {
      a.equal(reporting++, 0);
      await new Promise((r) => setTimeout(r, 1));
      reporting--;
    },
    worker: async () => ({
      cancel: async () => {},
      reset: async () => {},
      sync: async (lease, opts) => {
        await new Promise((r) => setTimeout(r, 5));
        await opts.onProgress?.({ saved: 0, skipped: 0, pending: 2, needed: 2 });
        if (lease.url.endsWith('title-1/')) throw new AppError('Unknown markup', 3);
        return { ...result, status: lease.url.endsWith('title-0/') ? 'unchanged' : 'complete' };
      },
    }),
  });
  await pool.run(
    {
      id: 'run',
      coordinatorId: 'owner',
      sourceId: 'sakuranovel',
      discoveryComplete: true,
      nextRequestAt: 0,
    },
    6,
  );
  a.equal(peak, 6);
  a.equal(seen.size, 12);
  a.equal(finished, 11);
  a.equal(failed, 1);
  a.equal(completed, true);
});
test('global failure cancels sibling workers and pauses run rather than consuming job retry budget', async () => {
  let paused = 0,
    cancelled = 0;
  const queue = {
    claim: async (_r: unknown, id: string) => ({ workerId: id }) as JobLease,
    heartbeat: async () => {},
    fail: async () => a.fail('global failure must not fail a job'),
    pause: async () => {
      paused++;
    },
    status: async () => null,
  } as unknown as CrawlQueue;
  const pool = new CatalogWorkerPool({
    queue,
    discover: async () => [],
    log: () => {},
    persist: async () => {},
    worker: async () => ({
      cancel: async () => {
        cancelled++;
      },
      reset: async () => {},
      sync: async () => {
        throw new AppError('bridge disconnected', 130);
      },
    }),
  });
  await a.rejects(
    pool.run(
      {
        id: 'run',
        coordinatorId: 'owner',
        sourceId: 'sakuranovel',
        discoveryComplete: true,
        nextRequestAt: 0,
      },
      2,
    ),
    /disconnected/,
  );
  a.equal(paused, 1);
  a.ok(cancelled >= 2);
});

test('source preserves tab closure and exhausted HTTP retry after observing partial DOM', async () => {
  const { SakuraSource } = await import('../src/modules/sources/sakuranovel/source.js');
  const { WorkerTabClosedError } = await import('../src/modules/browser/extension/transport.js');
  const { httpError } = await import('../src/shared/runtime.js');
  for (const failure of [new WorkerTabClosedError(), httpError(503)]) {
    const source = new SakuraSource('https://sakuranovel.id/series/test/', {
      navigate: async (_url, ready) => {
        ready('<main>Partially loaded</main>');
        throw failure;
      },
      close: async () => {},
      asset: async () => new Uint8Array(),
    });
    await a.rejects(source.discover(), (e) => e === failure);
  }
});

test('CLI rejects parallel Playwright before attempting a database connection', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/cli.ts', 'catalog:crawl', '--workers', '2', '--browser', 'playwright'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        CATALOG_MAX_WORKERS: '8',
        PGPOOL_MAX: '10',
        DATABASE_URL: 'postgresql://unused@127.0.0.1:1/unused',
      },
    },
  );
  a.notEqual(run.status, 0);
  a.match(run.stderr, /Playwright hanya mendukung satu worker/);
  a.doesNotMatch(run.stdout, /CONNECT/);
});
