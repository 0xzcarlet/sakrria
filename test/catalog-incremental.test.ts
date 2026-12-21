import test from 'node:test';
import a from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseNovelMetadata } from '../src/modules/sources/sakuranovel/catalog-parser.js';
import { CatalogSyncService } from '../src/modules/catalog/sync.service.js';
import { CatalogCrawlService, type CrawlReport } from '../src/modules/catalog/crawl.service.js';
import { chapterRef } from '../src/modules/novel/order.js';
import { hash } from '../src/shared/hash.js';
import { PageParseError } from '../src/modules/sources/errors.js';
import { AppError } from '../src/shared/errors.js';
import type { CatalogRepository, CatalogSource } from '../src/modules/catalog/ports.js';
import type { CatalogSnapshot, StoredAsset, StoredContent } from '../src/modules/catalog/models.js';
import type {
  CatalogSyncState,
  KnownChapter,
  SyncResult,
} from '../src/modules/catalog/sync-state.js';
const series = 'https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/';
const silent = () => {};
async function setup() {
  const novel = parseNovelMetadata(
    await readFile('examples/page title novel.html', 'utf8'),
    series,
  );
  let snapshot: CatalogSnapshot = {
    source: { id: 'sakuranovel', name: 'SakuraNovel', base_url: 'https://sakuranovel.id/' },
    novel,
    orderVerified: true,
    chapters: [],
  };
  const ref = (n: number, suffix = '') => ({
    ...chapterRef(`https://sakuranovel.id/incremental-${n}${suffix}/`, `Chapter ${n}`, n - 1),
    sequenceIndex: n - 1,
    listed_published_date: '2026-01-01',
    listed_published_raw: '01/01/2026',
  });
  snapshot.chapters = [ref(1), ref(2), ref(3)];
  const content = new Map<string, StoredContent>(),
    known = new Map<string, KnownChapter>();
  let exists = false,
    cover: StoredAsset | null = null,
    coverUrl: string | null = null,
    coverLoads = 0;
  let afterInventory: undefined | (() => void);
  let fail: string | undefined;
  const calls: string[] = [];
  const repository: CatalogRepository = {
    getSyncState: async (): Promise<CatalogSyncState | null> =>
      exists
        ? {
            chapters: structuredClone([...known.values()]),
            cover: structuredClone(cover),
            coverSourceUrl: coverUrl,
          }
        : null,
    saveInventory: async (s, c) => {
      exists = true;
      cover = c;
      coverUrl = s.novel.cover_source_url;
      for (const row of known.values()) row.current = false;
      for (const row of s.chapters) {
        const old = known.get(row.id);
        known.set(row.id, {
          id: row.id,
          url: row.url,
          rawLabel: row.rawLabel,
          listedDate: row.listed_published_date,
          current: true,
          complete: content.has(row.id),
          terminalFailure: old?.terminalFailure ?? false,
          retryRequired:
            !!old?.retryRequired ||
            (!!old?.complete &&
              (old.rawLabel !== row.rawLabel || old.listedDate !== row.listed_published_date)),
        });
      }
      afterInventory?.();
    },
    hasContent: async (id) => content.has(id),
    saveContent: async (_novel, ref, c) => {
      content.set(ref.id, c);
      known.get(ref.id)!.complete = true;
      known.get(ref.id)!.retryRequired = false;
    },
    recordFailure: async (id, _message, terminal = false) => {
      known.get(id)!.retryRequired = !terminal;
      known.get(id)!.terminalFailure = terminal;
    },
  };
  const source: CatalogSource = {
    discover: async () => structuredClone(snapshot),
    chapter: async (row) => {
      calls.push(row.id);
      if (row.id === fail) throw new AppError('Parser fixture gagal.', 3);
      return {
        title: row.rawLabel,
        raw: { html: `<p>Original narrative for ${row.id}</p>` },
        source_published_at: null,
        source_updated_at: null,
        uploader_name: null,
      };
    },
    asset: async () => {
      throw Error('not used');
    },
  };
  const assets = {
    verify: async () => true,
    put: async () => {
      coverLoads++;
      return {
        id: 'a'.repeat(64),
        storage_key: `assets/${'a'.repeat(64)}.webp`,
        mime_type: 'image/webp' as const,
        byte_size: 8,
        width: 1,
        height: 1,
      };
    },
  };
  return {
    service: new CatalogSyncService(repository, source, assets, silent),
    calls,
    source,
    content,
    known,
    ref,
    get snapshot() {
      return snapshot;
    },
    set snapshot(v: CatalogSnapshot) {
      snapshot = v;
    },
    get coverLoads() {
      return coverLoads;
    },
    set fail(id: string | undefined) {
      fail = id;
    },
    set afterInventory(fn: undefined | (() => void)) {
      afterInventory = fn;
    },
  };
}
test('unchanged complete title skips every chapter and reuses its existing verified cover', async () => {
  const s = await setup();
  a.equal((await s.service.sync(series)).saved, 3);
  s.calls.length = 0;
  const result = await s.service.sync(series);
  a.equal(result.status, 'unchanged');
  a.equal(result.saved, 0);
  a.equal(result.skipped, 3);
  a.equal(result.added, 0);
  a.equal(s.coverLoads, 1);
  a.deepEqual(s.calls, []);
});
test('new chapters download selectively; equal counts with a replaced URL still detect added/removed entries', async () => {
  const s = await setup();
  await s.service.sync(series);
  s.calls.length = 0;
  s.snapshot.chapters.push(s.ref(4));
  let result = await s.service.sync(series);
  a.equal(result.added, 1);
  a.equal(result.saved, 1);
  a.deepEqual(s.calls, [s.ref(4).id]);
  s.calls.length = 0;
  s.snapshot.chapters[1] = s.ref(2, '-replacement');
  result = await s.service.sync(series);
  a.equal(result.discovered, 4);
  a.equal(result.added, 1);
  a.equal(result.removed, 1);
  a.equal(result.saved, 1);
  a.deepEqual(s.calls, [s.ref(2, '-replacement').id]);
  a.ok(s.content.has(s.ref(2).id), 'historical content is retained');
});
test('equal counts with pending content resume only incomplete entries; shrinking inventory never deletes data', async () => {
  const s = await setup();
  let result = await s.service.sync(series, { limitChapters: 1 });
  a.equal(result.pending, 2);
  a.equal(result.status, 'partial');
  s.calls.length = 0;
  result = await s.service.sync(series);
  a.equal(result.saved, 2);
  a.equal(result.skipped, 1);
  a.equal(s.calls.length, 2);
  s.calls.length = 0;
  s.snapshot.chapters.pop();
  result = await s.service.sync(series);
  a.equal(result.removed, 1);
  a.equal(result.saved, 0);
  a.deepEqual(s.calls, []);
  a.equal(s.content.size, 3);
});
test('changed metadata survives interruption after inventory write and retries only that chapter', async () => {
  const s = await setup();
  await s.service.sync(series);
  s.calls.length = 0;
  s.snapshot.chapters[1]!.rawLabel = 'Chapter 2 revised';
  const controller = new AbortController();
  s.afterInventory = () => controller.abort();
  await a.rejects(
    s.service.sync(series, { signal: controller.signal }),
    (e) => e instanceof AppError && e.exitCode === 130,
  );
  a.equal(s.known.get(s.ref(2).id)!.retryRequired, true);
  a.equal(s.content.size, 3);
  s.afterInventory = undefined;
  s.calls.length = 0;
  const result = await s.service.sync(series);
  a.equal(result.saved, 1);
  a.deepEqual(s.calls, [s.ref(2).id]);
  a.equal(s.known.get(s.ref(2).id)!.retryRequired, false);
});
const completed: SyncResult = {
  status: 'complete',
  discovered: 3,
  saved: 3,
  skipped: 0,
  added: 3,
  changed: 0,
  removed: 0,
  pending: 0,
  remaining: 0,
};
test('crawl advances past unchanged and failed titles, persists failures and finishes the remaining title', async () => {
  const calls: string[] = [],
    reports: CrawlReport[] = [];
  const service = new CatalogCrawlService(
    { page: async () => ({ links: ['first', 'broken', 'last'], next: null }) },
    {
      sync: async (url) => {
        calls.push(url);
        if (url === 'broken') throw Error('SECRET_COOKIE');
        return url === 'first'
          ? { ...completed, status: 'unchanged', saved: 0, skipped: 3 }
          : completed;
      },
    },
    silent,
    async (report) => {
      reports.push(structuredClone(report));
    },
  );
  const result = await service.run('start');
  a.deepEqual(calls, ['first', 'broken', 'last']);
  a.equal(result.unchanged, 1);
  a.equal(result.completed, 1);
  a.equal(result.failures.length, 1);
  a.equal(result.state, 'with_errors');
  a.ok(result.finishedAt);
  a.doesNotMatch(JSON.stringify(result), /SECRET_COOKIE/);
  a.equal(reports.at(-1)?.attempted, 3);
});
test('crawl stops cleanly for global database/browser failure, cancellation and pagination loops', async () => {
  for (const error of [
    Object.assign(Error('database disconnected'), { code: '08006' }),
    new AppError('Browser closed', 130),
    new AppError('Access denied', 4),
  ]) {
    const calls: string[] = [],
      reports: CrawlReport[] = [];
    const service = new CatalogCrawlService(
      { page: async () => ({ links: ['first', 'last'], next: null }) },
      {
        sync: async (url) => {
          calls.push(url);
          throw error;
        },
      },
      silent,
      async (report) => {
        reports.push(structuredClone(report));
      },
    );
    await a.rejects(service.run('start'));
    a.deepEqual(calls, ['first']);
    a.ok(['failed', 'interrupted'].includes(reports.at(-1)!.state));
  }
  const loop = new CatalogCrawlService(
    { page: async () => ({ links: ['first'], next: 'start' }) },
    { sync: async () => completed },
    silent,
  );
  await a.rejects(loop.run('start'), /berulang/);
  const controller = new AbortController();
  controller.abort();
  await a.rejects(
    loop.run('start', { signal: controller.signal }),
    (e) => e instanceof AppError && e.exitCode === 130,
  );
});
test('crawl deduplicates URLs and honors the novel limit without starting another title', async () => {
  const calls: string[] = [];
  const service = new CatalogCrawlService(
    { page: async () => ({ links: ['a', 'a', 'b', 'c'], next: null }) },
    {
      sync: async (url) => {
        calls.push(url);
        return completed;
      },
    },
    silent,
  );
  const result = await service.run('start', { limitNovels: 2 });
  a.deepEqual(calls, ['a', 'b']);
  a.equal(result.state, 'limited');
  a.equal(result.attempted, 2);
});

test('crawl report retains chapters already saved when a title fails halfway', async () => {
  const reports: CrawlReport[] = [];
  const service = new CatalogCrawlService(
    { page: async () => ({ links: ['partial-failure', 'next'], next: null }) },
    {
      sync: async (url, options) => {
        if (url === 'partial-failure') {
          await options.onProgress?.({ saved: 2, skipped: 1, pending: 4, needed: 6 });
          throw new AppError('Synthetic parser failure', 3);
        }
        return completed;
      },
    },
    silent,
    async (report) => {
      reports.push(structuredClone(report));
    },
  );
  const report = await service.run('start');
  a.equal(report.failures.length, 1);
  a.equal(report.completed, 1);
  a.equal(report.savedChapters, 5);
  const failed = reports.find(
    (r) => r.currentSeries?.url === 'partial-failure' && r.currentSeries.status === 'failed',
  );
  a.equal(failed?.currentSeries?.saved, 2);
  a.ok(report.finishedAt);
});

test('scraping finishes empty/image chapters, continues, and skips them across sessions and refresh', async () => {
  const s = await setup();
  const read = s.source.chapter;
  s.source.chapter = async (ref) => {
    const page = await read(ref);
    if (ref.id === s.ref(1).id) page.raw.html = '';
    if (ref.id === s.ref(2).id) page.raw.html = '<p><img src="only.png"></p>';
    return page;
  };
  const result = await s.service.sync(series);
  a.equal(result.status, 'complete');
  a.equal(result.saved, 1);
  a.equal(result.failed, 2);
  a.equal(result.pending, 0);
  a.equal(result.remaining, 0);
  a.equal(s.known.get(s.ref(1).id)?.terminalFailure, true);
  s.calls.length = 0;
  a.equal((await s.service.sync(series)).status, 'unchanged');
  a.deepEqual(s.calls, []);
  s.snapshot.chapters[0]!.rawLabel = 'Chapter 1 revised';
  await s.service.sync(series, { refresh: true });
  a.deepEqual(s.calls, [s.ref(3).id]);
});

test('scrape chapter limit counts empty chapters and leaves the rest pending', async () => {
  const s = await setup();
  const read = s.source.chapter;
  s.source.chapter = async (ref) => ({ ...(await read(ref)), raw: { html: '' } });
  const result = await s.service.sync(series, { limitChapters: 1 });
  a.equal(result.status, 'partial');
  a.equal(result.failed, 1);
  a.equal(result.saved, 0);
  a.equal(result.pending, 2);
  a.equal(result.remaining, 2);
  a.equal(s.calls.length, 1);
});

test('scrape persists parser failures as terminal, finishes the novel and does not revisit them', async () => {
  const s = await setup();
  const read = s.source.chapter;
  s.source.chapter = async (ref) => {
    const page = await read(ref);
    if (ref.id === s.ref(1).id)
      throw new PageParseError(
        'Parser chapter: Identitas judul chapter berbeda; review diperlukan.',
        3,
        'chapter',
      );
    if (ref.id === s.ref(2).id)
      throw new PageParseError(
        'Parser chapter: Chapter terpotong/preview/locked atau pagination belum terverifikasi.',
        2,
        'chapter',
      );
    return page;
  };
  const result = await s.service.sync(series);
  a.equal(result.status, 'complete');
  a.equal(result.saved, 1);
  a.equal(result.failed, 2);
  a.equal(result.remaining, 0);
  a.equal(s.known.get(s.ref(1).id)?.terminalFailure, true);
  a.equal(s.known.get(s.ref(2).id)?.terminalFailure, true);
  s.calls.length = 0;
  a.equal((await s.service.sync(series)).status, 'unchanged');
  a.deepEqual(s.calls, []);
});
