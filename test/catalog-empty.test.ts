import test from 'node:test';
import a from 'node:assert/strict';
import { CatalogSyncService } from '../src/modules/catalog/sync.service.js';
import { SakuraCatalogSource } from '../src/modules/sources/sakuranovel/catalog.source.js';
import { SavedPagesBrowser } from '../src/modules/sources/saved-pages.browser.js';
import { chapterRef } from '../src/modules/novel/order.js';
import { parseChapter } from '../src/modules/sources/sakuranovel/parser.js';
import { AppError } from '../src/shared/errors.js';
import type {
  CatalogRepository,
  CatalogSource,
  CatalogAssetStore,
} from '../src/modules/catalog/ports.js';
import type { MissingChapterInventory, StoredContent } from '../src/modules/catalog/models.js';

function fixture() {
  const inventory: MissingChapterInventory = {
    novelId: 'novel-id',
    title: 'Novel Example',
    chapters: [1, 2, 3].map((n) => ({
      ...chapterRef(`https://sakuranovel.id/example-chapter-${n}/`, `Chapter ${n}`, n - 1),
      listed_published_date: null,
      listed_published_raw: null,
    })),
  };
  const saved: StoredContent[] = [],
    fetched: string[] = [],
    failed: string[] = [],
    terminal: string[] = [],
    logs: string[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected metadata/asset operation');
  };
  const repository: CatalogRepository = {
    getSyncState: unexpected,
    saveInventory: unexpected,
    hasContent: unexpected,
    saveContent: async (novelId, ref, content) => {
      a.equal(novelId, inventory.novelId);
      a.equal(ref.url, fetched.at(-1));
      saved.push(content);
    },
    recordFailure: async (id, _message, permanent) => {
      failed.push(id);
      if (permanent) terminal.push(id);
    },
  };
  const source: CatalogSource = {
    discover: unexpected,
    asset: unexpected,
    chapter: async (ref) => {
      fetched.push(ref.url);
      return {
        title: ref.rawLabel,
        raw: { html: '<p>Chapter narrative.</p><img src="https://external.example/image.png">' },
        source_published_at: null,
        source_updated_at: null,
        uploader_name: null,
      };
    },
  };
  const assets: CatalogAssetStore = { put: unexpected, verify: unexpected };
  const service = new CatalogSyncService(repository, source, assets, (s) => logs.push(s));
  return { inventory, source, service, saved, fetched, failed, terminal, logs };
}
test('empty sync uses persisted chapter URLs, strips images, and reports title and remaining count', async () => {
  const f = fixture();
  const pending: number[] = [];
  const result = await f.service.syncMissing(f.inventory, {
    onProgress: async (p) => {
      pending.push(p.pending);
    },
  });
  a.deepEqual(
    f.fetched,
    f.inventory.chapters.map((c) => c.url),
  );
  a.equal(result.status, 'complete');
  a.equal(result.saved, 3);
  a.equal(result.remaining, 0);
  a.deepEqual(pending, [2, 1, 0]);
  a.ok(
    f.saved.every(
      (c) => c.content_text === 'Chapter narrative.' && !c.content_html.includes('<img'),
    ),
  );
  a.match(f.logs.at(-1)!, /Novel Example.*Chapter 3.*sisa 0/);
});
test('empty sync limit leaves accurate pending and does not fetch beyond the limit', async () => {
  const f = fixture();
  const result = await f.service.syncMissing(f.inventory, { limitChapters: 1 });
  a.equal(result.status, 'partial');
  a.equal(result.pending, 2);
  a.equal(f.fetched.length, 1);
});
test('empty sync preserves completed saves and records the failing chapter', async () => {
  const f = fixture();
  const read = f.source.chapter;
  f.source.chapter = async (ref) => {
    if (ref === f.inventory.chapters[1]) throw new AppError('Invalid chapter', 3);
    return read(ref);
  };
  await a.rejects(f.service.syncMissing(f.inventory), /Invalid chapter/);
  a.equal(f.saved.length, 1);
  a.deepEqual(f.failed, [f.inventory.chapters[1]!.id]);
});
test('empty sync stops after cancellation without fetching more chapters', async () => {
  const f = fixture();
  const abort = new AbortController();
  await a.rejects(
    f.service.syncMissing(f.inventory, {
      signal: abort.signal,
      onProgress: async () => {
        abort.abort();
      },
    }),
    /diinterupsi/,
  );
  a.equal(f.saved.length, 1);
  a.equal(f.fetched.length, 1);
});
test('catalog chapter adapter reads a stored reference without series discovery', async () => {
  const browser = await SavedPagesBrowser.openFiles(['examples/page detail novel.html']);
  const url = 'https://sakuranovel.id/fabre-in-sichuans-tang-family-chapter-43-bahasa-indonesia/';
  const source = new SakuraCatalogSource(browser);
  const page = await source.chapter({
    ...chapterRef(url, 'Fabre in Sichuan’s Tang Family Chapter 43 Bahasa Indonesia', 42),
    listed_published_date: null,
    listed_published_raw: null,
  });
  a.ok(page.raw.html.length > 100);
  a.match(page.title, /43/);
});

test('empty sync immediately starts the next request after saving, without pacing sleeps', async () => {
  const f = fixture();
  const { SourceLimiter } = await import('../src/modules/browser/source-limiter.js');
  const limiter = new SourceLimiter(
    0,
    3,
    0,
    undefined,
    undefined,
    () => 100,
    async () => {
      a.fail('Successful requests must not wait for a fixed delay');
    },
  );
  const read = f.source.chapter;
  f.source.chapter = async (ref) => {
    a.equal(
      f.saved.length,
      f.fetched.length,
      'Previous chapter must be saved before requesting the next',
    );
    return limiter.run('worker-1', () => read(ref));
  };
  const result = await f.service.syncMissing(f.inventory);
  a.equal(result.saved, 3);
  a.equal(limiter.activeRequests, 0);
});

test('sync-empty defaults to zero delay and accepts explicit zero while other commands keep their pacing', async () => {
  const { Command } = await import('commander');
  const { registerCatalogCommands } = await import('../src/interfaces/cli/catalog.js');
  const cli = new Command().exitOverride();
  registerCatalogCommands(cli);
  const empty = cli.commands.find((c) => c.name() === 'catalog:sync-empty')!;
  a.equal(empty.opts().delayMs, 0);
  empty.parseOptions(['--delay-ms', '0']);
  a.equal(empty.opts().delayMs, 0);
  const sync = cli.commands.find((c) => c.name() === 'catalog:sync')!;
  a.equal(sync.opts().delayMs, 3000);
  const crawl = cli.commands.find((c) => c.name() === 'catalog:crawl')!;
  a.equal(crawl.opts().delayMs, 10);
  crawl.parseOptions(['--delay-ms', '10']);
  a.equal(crawl.opts().delayMs, 10);
});

for (const html of [
  '',
  '<p> &nbsp; </p>',
  '<p><img src="https://example.com/only.png"></p>',
  '<svg><text>Illustration</text></svg>',
]) {
  test(`empty sync finishes non-text chapter and continues: ${html}`, async () => {
    const f = fixture();
    const read = f.source.chapter;
    f.source.chapter = async (ref) => {
      const page = await read(ref);
      if (ref === f.inventory.chapters[1]) page.raw.html = html;
      return page;
    };
    const progress: number[] = [];
    const result = await f.service.syncMissing(f.inventory, {
      onProgress: async (p) => {
        progress.push(p.pending);
      },
    });
    a.equal(result.status, 'complete');
    a.equal(result.saved, 2);
    a.equal(result.failed, 1);
    a.equal(result.pending, 0);
    a.equal(result.remaining, 0);
    a.deepEqual(f.terminal, [f.inventory.chapters[1]!.id]);
    a.deepEqual(progress, [2, 1, 0]);
    a.equal(f.fetched.length, 3);
    a.ok(f.logs.some((s) => s.includes('[FAILED DONE]')));
  });
}

test('empty sync chapter limit counts terminal failures as finished work', async () => {
  const f = fixture();
  const read = f.source.chapter;
  f.source.chapter = async (ref) => ({
    ...(await read(ref)),
    raw: { html: '<img src="only.png">' },
  });
  const result = await f.service.syncMissing(f.inventory, { limitChapters: 1 });
  a.equal(result.saved, 0);
  a.equal(result.failed, 1);
  a.equal(result.remaining, 2);
  a.equal(f.fetched.length, 1);
});

test('catalog accepts verified empty containers immediately but still rejects invalid pages', async () => {
  const ref = fixture().inventory.chapters[0]!;
  for (const body of ['', '<img src="only.png">']) {
    const html = `<h2 class="title-chapter">${ref.rawLabel}</h2><div id="chapter-content">${body}</div>`;
    const source = new SakuraCatalogSource({
      open: async () => {},
      close: async () => {},
      asset: async () => {
        throw new Error('Unexpected asset request');
      },
      navigate: async (_url, ready) => {
        a.equal(ready(html), true, 'empty chapter must not cause navigation retries');
        return html;
      },
    });
    a.equal((await source.chapter(ref)).raw.html, body);
    a.throws(() => parseChapter(html, ref), /kosong/);
    a.throws(
      () => parseChapter(html.replace(ref.rawLabel, 'Wrong chapter'), ref, [], true),
      /Identitas/,
    );
    a.throws(
      () => parseChapter(html.replace('chapter-content', 'other'), ref, [], true),
      /Kontainer/,
    );
    a.throws(() => parseChapter(html + '<div class="locked"></div>', ref, [], true), /locked/);
  }
  a.throws(
    () =>
      parseChapter(
        `<h2 class="title-chapter">${ref.rawLabel}</h2><div id="chapter-content">Access denied</div>`,
        ref,
        [],
        true,
      ),
    /error/,
  );
});

for (const invalid of ['heading', 'locked', 'container']) {
  test(`sync-empty flags actual parser failure (${invalid}) and continues within the same novel`, async () => {
    const f = fixture();
    const adapter = new SakuraCatalogSource({
      open: async () => {},
      close: async () => {},
      asset: async () => {
        throw new Error('Unexpected asset request');
      },
      navigate: async (url, ready) => {
        f.fetched.push(url);
        const ref = f.inventory.chapters.find((c) => c.url === url)!;
        let html = `<h2 class="title-chapter">${ref.rawLabel}</h2><div id="chapter-content"><p>Narrative.</p></div>`;
        if (ref === f.inventory.chapters[1]) {
          if (invalid === 'heading') html = html.replace(ref.rawLabel, 'Wrong chapter');
          if (invalid === 'locked') html += '<div class="locked"></div>';
          if (invalid === 'container') html = html.replace('chapter-content', 'other');
          a.equal(ready(html), false);
          throw new AppError('Struktur halaman tidak dikenal atau konten belum lengkap.');
        }
        a.equal(ready(html), true);
        return html;
      },
    });
    f.source.chapter = (ref) => adapter.chapter(ref);
    const progress: number[] = [];
    const result = await f.service.syncMissing(f.inventory, {
      onProgress: async (p) => {
        progress.push(p.pending);
      },
    });
    a.equal(result.status, 'complete');
    a.equal(result.saved, 2);
    a.equal(result.failed, 1);
    a.equal(result.remaining, 0);
    a.deepEqual(progress, [2, 1, 0]);
    a.deepEqual(f.terminal, [f.inventory.chapters[1]!.id]);
    a.equal(f.fetched.length, 3);
    a.ok(f.logs.some((s) => /FAILED DONE.*Parser chapter:/.test(s)));
  });
}

test('sync-empty preserves temporary HTTP failures, tab closure and interruption without terminal flags', async () => {
  for (const error of [
    new AppError('HTTP 503.', 1, true),
    new AppError('HTTP 403.', 4),
    new AppError('Diinterupsi.', 130),
    Object.assign(new AppError('Worker tab closed.', 3), { workerTabClosed: true }),
  ]) {
    const f = fixture();
    const adapter = new SakuraCatalogSource({
      open: async () => {},
      close: async () => {},
      asset: async () => new Uint8Array(),
      navigate: async (_url, ready) => {
        ready('<h2 class="title-chapter">Wrong chapter</h2><div id="chapter-content"></div>');
        throw error;
      },
    });
    f.source.chapter = (ref) => adapter.chapter(ref);
    await a.rejects(f.service.syncMissing(f.inventory), (e) => e === error);
    a.deepEqual(f.terminal, []);
  }
});
