import type { Pool } from 'pg';
import { join } from 'node:path';
import type { BrowserSession } from '../modules/browser/ports.js';
import { browserPolicy } from '../modules/browser/policy.js';
import { ExtensionPool } from '../modules/browser/extension/pool.js';
import { SourceLimiter } from '../modules/browser/source-limiter.js';
import { PostgresCrawlQueue } from '../modules/catalog/postgres/queue.repository.js';
import { PostgresCatalogRepository } from '../modules/catalog/postgres/catalog.repository.js';
import { CatalogWorkerPool } from '../modules/catalog/worker-pool.service.js';
import { CatalogSyncService, type SyncOptions } from '../modules/catalog/sync.service.js';
import {
  SakuraCatalogSource,
  SAKURA_CATALOG_SOURCE,
} from '../modules/sources/sakuranovel/catalog.source.js';
import { SakuraSource } from '../modules/sources/sakuranovel/source.js';
import { parseCatalogList } from '../modules/sources/sakuranovel/catalog-list.js';
import { WebpAssets } from '../modules/catalog/webp-assets.js';
import { R2Assets } from '../modules/catalog/r2-assets.js';
import { assetStorageConfig } from '../modules/storage/r2/config.js';
import { R2Publisher } from '../modules/storage/r2/publisher.js';
import { atomicJson } from '../shared/filesystem.js';
import { assert, AppError } from '../shared/errors.js';
import type { Log } from '../shared/logging.js';
import type { JobLease, QueueStatus } from '../modules/catalog/queue.js';
import type { WorkerScope } from '../modules/browser/extension/transport.js';
import { createBrowserSession, type BrowserOptions } from './source-factory.js';
import { CheckpointService } from '../modules/jobs/checkpoint.service.js';
import { FileJobRepository } from '../modules/storage/filesystem/job.repository.js';
export interface CatalogRunOptions extends BrowserOptions, SyncOptions {
  workers: number;
  maxWorkers: number;
  maxConcurrentRequests: number;
  limitNovels?: number;
  newRun?: boolean;
  resume?: boolean;
}
export async function executeCatalogRun(input: {
  kind: 'crawl' | 'sync' | 'import' | 'empty';
  url: string;
  home: string;
  storage: string;
  pool: Pool;
  options: CatalogRunOptions;
  signal: AbortSignal;
  log: Log;
  savedBrowser?: BrowserSession;
}) {
  const { kind, home, storage, pool, options, signal, log } = input;
  let url = input.url;
  const assetConfig = kind === 'empty' ? undefined : assetStorageConfig();
  const queue = new PostgresCrawlQueue(pool);
  await queue.ensureSource(SAKURA_CATALOG_SOURCE);
  const settings = {
    mode: kind,
    refresh: !!options.refresh,
    metadataOnly: !!options.metadataOnly,
    limitNovels: options.limitNovels ?? null,
    limitChapters: options.limitChapters ?? null,
    chapterUrls: options.chapterUrls ? [...options.chapterUrls].sort() : null,
    storage,
  };
  const previous = options.resume
    ? await queue.resumePrevious(SAKURA_CATALOG_SOURCE.id, kind, storage)
    : undefined;
  if (previous) {
    url = previous.url;
    options.refresh = !!previous.settings.refresh;
    options.metadataOnly = !!previous.settings.metadataOnly;
    options.limitNovels = (previous.settings.limitNovels as number | undefined) ?? undefined;
    options.limitChapters = (previous.settings.limitChapters as number | undefined) ?? undefined;
    log(
      `[RESUME] sesi ${previous.run.id} | antrean dan opsi sebelumnya dipakai; job selesai dilewati`,
    );
  }
  const run =
    previous?.run ?? (await queue.start(SAKURA_CATALOG_SOURCE.id, url, settings, options.newRun));
  const publisher = assetConfig?.mode === 'r2' ? new R2Publisher(assetConfig) : undefined;
  log(
    `[RUN] ${run.id} | workers ${options.workers} | ${run.discoveryComplete ? 'resume' : 'discovery'} | concurrent requests ${options.maxConcurrentRequests} | delay ${options.delayMs}ms/worker`,
  );
  const limiter = new SourceLimiter(
    Math.max(0, options.delayMs),
    options.maxConcurrentRequests,
    Math.max(run.nextRequestAt, Date.now()),
    (next) => queue.reserve(run, next),
    signal,
  );
  let extension: ExtensionPool | undefined,
    legacy: BrowserSession | undefined = input.savedBrowser,
    capable = false;
  let opening: Promise<void> | undefined, initializing: Promise<void> | undefined;
  const connect = () =>
    (opening ??= (async () => {
      if (legacy) return;
      if (options.browser === 'extension') {
        extension = new ExtensionPool(
          home,
          browserPolicy(url, options.assetHost),
          options.delayMs,
          log,
          limiter,
          signal,
        );
        capable = await extension.open();
      } else {
        const checkpoint = new CheckpointService(
          new FileJobRepository(join(storage, 'runs', run.id, 'discovery')),
        );
        legacy = createBrowserSession(url, home, options, checkpoint, log, signal);
        await legacy.open();
      }
    })());
  const initialize = () =>
    (initializing ??= (async () => {
      await connect();
      if (extension) await extension.init(options.workers, options.maxWorkers, capable);
    })());
  const previousTitle = process.title;
  let emptyRemaining = 0;
  const setTitle = (title: string) => {
    const clean = title.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
    process.title = clean;
    if (process.stdout.isTTY) process.stdout.write(`\x1b]0;${clean}\x07`);
  };
  const coordinator = new CatalogWorkerPool({
    queue,
    log,
    cancelAll: async () => {
      limiter.close();
      if (extension) await extension.abort();
      await legacy?.close();
    },
    persist: async (status) => {
      await atomicJson(join(storage, 'crawl-reports', `${run.id}.json`), status);
      await atomicJson(join(storage, 'crawl-report.json'), status);
    },
    discover: async () => {
      if (kind === 'empty') {
        const series = await new PostgresCatalogRepository(pool).missingSeries(
          SAKURA_CATALOG_SOURCE.id,
        );
        return series.map((item) => item.url);
      }
      if (kind !== 'crawl') return [url];
      await connect();
      const browser = extension?.discovery() ?? legacy!;
      const reader = new SakuraSource(
        url,
        browser,
        join(storage, 'diagnostics', run.id, 'discovery'),
      );
      const seen = new Set<string>(),
        titles = new Set<string>();
      let next: string | null = url;
      while (next) {
        assert(!signal.aborted, 'Discovery diinterupsi.', 130);
        assert(
          !seen.has(next) && seen.size < 10000,
          'Pagination katalog berulang/melewati batas.',
          3,
        );
        seen.add(next);
        const pageUrl: string = next;
        const page: ReturnType<typeof parseCatalogList> = await reader.readPage(
          pageUrl,
          'series',
          (html) => parseCatalogList(html, pageUrl),
        );
        for (const title of page.links) {
          titles.add(title);
          if (options.limitNovels && titles.size >= options.limitNovels) break;
        }
        log(`[DISCOVERY] ${titles.size} judul unik`);
        if (options.limitNovels && titles.size >= options.limitNovels) break;
        next = page.next;
      }
      return [...titles];
    },
    worker: async (workerId, workerSignal) => {
      if (kind !== 'empty') await initialize();
      let scope: WorkerScope | undefined,
        currentLease: JobLease | undefined,
        attempt: AbortController | undefined;
      const cancelAttempt = () => attempt?.abort();
      workerSignal.addEventListener('abort', cancelAttempt);
      return {
        sync: async (lease, opts) => {
          if (workerSignal.aborted) throw new AppError('Worker dibatalkan.', 130);
          if (kind === 'empty') await initialize();
          currentLease = lease;
          scope = { workerId, jobId: lease.jobId, leaseVersion: lease.version };
          attempt = new AbortController();
          await extension?.assign(scope);
          const browser =
            extension?.browser(
              workerId,
              () => scope,
              attempt.signal,
              (waiting) => queue.verification(lease, waiting),
            ) ?? legacy!;
          const source = new SakuraCatalogSource(
            browser,
            join(storage, 'diagnostics', run.id, lease.jobId, lease.version),
          );
          const localAssets = new WebpAssets(storage, (assetUrl) => source.asset(assetUrl));
          const assets = publisher
            ? new R2Assets(localAssets, publisher, attempt.signal)
            : localAssets;
          const repository = new PostgresCatalogRepository(pool, lease);
          const service = new CatalogSyncService(repository, source, assets, (message) =>
            log(`[${workerId}] ${message}`),
          );
          try {
            if (kind === 'empty') {
              const inventory = await repository.missingChapters(lease.url);
              let lastPending = inventory.chapters.length;
              return await service.syncMissing(inventory, {
                ...opts,
                signal: attempt.signal,
                onProgress: async (progress) => {
                  emptyRemaining -= lastPending - progress.pending;
                  lastPending = progress.pending;
                  setTitle(`Sync ${inventory.title} | sisa ${emptyRemaining} chapter`);
                  log(`[TOTAL] sisa ${emptyRemaining} chapter kosong`);
                  await opts.onProgress?.(progress);
                },
              });
            }
            return await service.sync(lease.url, { ...opts, signal: attempt.signal });
          } finally {
            await extension?.release(workerId);
            scope = undefined;
            currentLease = undefined;
          }
        },
        cancel: async () => {
          cancelAttempt();
          if (extension) await extension.cancel(workerId);
        },
        reset: async () => {
          if (currentLease) scope = undefined;
          if (extension) await extension.reset(workerId);
        },
      };
    },
  });
  try {
    if (kind === 'empty') {
      const series = await new PostgresCatalogRepository(pool).missingSeries(
        SAKURA_CATALOG_SOURCE.id,
      );
      emptyRemaining = series.reduce((sum, item) => sum + item.pending, 0);
      setTitle(`Sync chapter kosong | sisa ${emptyRemaining}`);
      log(`[EMPTY] ${series.length} judul | sisa ${emptyRemaining} chapter kosong`);
    }
    return await coordinator.run(run, options.workers, { ...options, signal });
  } finally {
    if (kind === 'empty') setTitle(previousTitle);
    limiter.close();
    publisher?.close();
    await extension?.close().catch(() => {});
    await legacy?.close().catch(() => {});
  }
}
export function summarizeCatalogRun(status: QueueStatus, log: Log) {
  log(
    `[DONE] run ${status.id} | ${status.state} | ${Object.entries(status.jobs)
      .map(([state, n]) => `${state} ${n}`)
      .join(' | ')}`,
  );
  // Preserve the familiar per-title summary for single-job runs.
  if (status.progress.length === 1) {
    const job = status.progress[0] as { progress?: { saved?: number; skipped?: number } };
    if (job.progress?.saved !== undefined)
      log(`[RESULT] saved ${job.progress.saved}; skipped ${job.progress.skipped ?? 0}`);
  }
}
