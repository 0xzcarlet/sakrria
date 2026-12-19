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
  a.equal(
    workerConfiguration(6, { CATALOG_MAX_WORKERS: '8', PGPOOL_MAX: '8' }).maxConcurrentRequests,
    6,
  );
  a.equal(
    workerConfiguration(6, {
      CATALOG_MAX_WORKERS: '8',
      PGPOOL_MAX: '8',
      CATALOG_MAX_CONCURRENT_REQUESTS: '2',
    }).maxConcurrentRequests,
    2,
  );
  a.equal(
    workerConfiguration(2, {
      CATALOG_MAX_WORKERS: '8',
      PGPOOL_MAX: '8',
      CATALOG_MAX_CONCURRENT_REQUESTS: '20',
    }).maxConcurrentRequests,
    2,
  );
  for (const n of ['0', '-1', 'bad', '1.5'])
    a.throws(
      () => workerConfiguration(1, { CATALOG_MAX_CONCURRENT_REQUESTS: n }),
      /CATALOG_MAX_CONCURRENT_REQUESTS/,
    );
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
test('per-worker pacing allows an immediate first request for each worker and preserves spacing across jobs', async () => {
  let now = 100;
  const starts: Array<[string, number]> = [],
    reservations: number[] = [];
  const limiter = new SourceLimiter(
    3000,
    6,
    0,
    async (n) => {
      reservations.push(n);
    },
    undefined,
    () => now,
    async (ms) => {
      now += ms;
    },
  );
  const request = (worker: string) =>
    limiter.run(worker, async () => {
      starts.push([worker, now]);
    });
  await Promise.all(Array.from({ length: 6 }, (_, i) => request(`worker-${i + 1}`)));
  a.deepEqual(
    starts.map(([, at]) => at),
    Array(6).fill(100),
  );
  await request('worker-1');
  a.equal(starts.at(-1)![1], 3100);
  await request('worker-2');
  a.equal(starts.at(-1)![1], 3100);
  a.deepEqual(reservations, []);
  await limiter.cooldown(7000);
  await request('worker-3');
  a.equal(starts.at(-1)![1], 10100);
  a.deepEqual(reservations, [10100]);
});
test('global verification, persisted cooldown and abort block new requests across workers', async () => {
  let now = 100,
    ticks = 0;
  const limiter = new SourceLimiter(
    3000,
    5,
    1000,
    undefined,
    undefined,
    () => now,
    async (ms) => {
      now += ms;
      if (++ticks === 3) limiter.pause('worker-1', false);
    },
  );
  limiter.pause('worker-1', true);
  let started = -1;
  await limiter.run('worker-2', async () => {
    started = now;
  });
  a.equal(started, 1000);
  const abort = new AbortController();
  abort.abort();
  await a.rejects(
    limiter.run('worker-3', async () => a.fail('aborted request started'), abort.signal),
    /dibatalkan/,
  );
  limiter.close();
  await a.rejects(
    limiter.run('worker-4', async () => a.fail('closed limiter started')),
    /dibatalkan/,
  );
});
test('request slots are held until completion, obey env cap and release after errors', async () => {
  const limiter = new SourceLimiter(0, 2);
  const releases: Array<() => void> = [];
  let active = 0,
    peak = 0,
    started = 0;
  const tasks = Array.from({ length: 5 }, (_, i) =>
    limiter.run(`worker-${i}`, async () => {
      started++;
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--;
    }),
  );
  await new Promise((r) => setTimeout(r, 10));
  a.equal(started, 2);
  releases.splice(0).forEach((release) => release());
  await new Promise((r) => setTimeout(r, 120));
  a.equal(started, 4);
  releases.splice(0).forEach((release) => release());
  await new Promise((r) => setTimeout(r, 120));
  a.equal(started, 5);
  releases.splice(0).forEach((release) => release());
  await Promise.all(tasks);
  a.equal(peak, 2);
  await a.rejects(
    limiter.run('worker-1', async () => {
      throw new Error('synthetic failure');
    }),
  );
  a.equal(await limiter.run('worker-1', async () => 'recovered'), 'recovered');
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

test('five extension workers actually dispatch five requests before any response finishes', async () => {
  const { ExtensionBrowser } =
    await import('../src/modules/browser/extension/extension.browser.js');
  const { ExtensionTransport } = await import('../src/modules/browser/extension/transport.js');
  const { browserPolicy } = await import('../src/modules/browser/policy.js');
  const limiter = new SourceLimiter(3000, 5),
    transport = new ExtensionTransport('/tmp/unused', () => {});
  let release!: () => void,
    allStarted!: () => void,
    active = 0,
    peak = 0,
    started = 0;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const dispatched = new Promise<void>((r) => {
    allStarted = r;
  });
  transport.request = async (method, params) => {
    a.ok(['navigate', 'asset'].includes(method));
    active++;
    peak = Math.max(peak, active);
    if (++started === 5) allStarted();
    await held;
    active--;
    return method === 'asset'
      ? { base64: 'AQID', mime: 'image/png' }
      : { url: (params as { url: string }).url, html: '<main>ready</main>' };
  };
  const tasks = Array.from({ length: 5 }, (_, i) => {
    const workerId = `worker-${i + 1}`;
    const browser = new ExtensionBrowser(
      '/tmp/unused',
      browserPolicy('https://sakuranovel.id/'),
      3000,
      () => {},
      async () => {},
      undefined,
      {
        workerId,
        transport,
        scope: () => ({ workerId, jobId: `job-${i}`, leaseVersion: '1' }),
        limiter,
      },
    );
    return i < 3
      ? browser.navigate(`https://sakuranovel.id/test-${i}/`, () => true)
      : browser.asset(`https://sakuranovel.id/cover-${i}.png`);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      dispatched,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Requests are still serialized')), 2000);
      }),
    ]);
    a.equal(peak, 5);
    a.equal(started, 5);
    a.equal(active, 5);
  } finally {
    clearTimeout(timer);
    release();
    limiter.close();
    await Promise.allSettled(tasks);
  }
});
