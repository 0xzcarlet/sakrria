import test from 'node:test';
import a from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { load } from 'cheerio';
import sharp from 'sharp';
import {
  parseNovelMetadata,
  pagePublication,
  parseDate,
} from '../src/modules/sources/sakuranovel/catalog-parser.js';
import { parseCatalogList } from '../src/modules/sources/sakuranovel/catalog-list.js';
import { SavedPagesBrowser } from '../src/modules/sources/saved-pages.browser.js';
import { SakuraCatalogSource } from '../src/modules/sources/sakuranovel/catalog.source.js';
import { CatalogSyncService } from '../src/modules/catalog/sync.service.js';
import { WebpAssets } from '../src/modules/catalog/webp-assets.js';
import { databaseConfig } from '../src/modules/catalog/postgres/database.js';
import { validateSnapshot } from '../src/modules/catalog/validation.js';
import type { CatalogRepository } from '../src/modules/catalog/ports.js';
import type { StoredContent } from '../src/modules/catalog/models.js';
import { temp } from './helpers.js';
const series = 'https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/';
const chapter = 'https://sakuranovel.id/fabre-in-sichuans-tang-family-chapter-43-bahasa-indonesia/';
const files = ['examples/page title novel.html', 'examples/page detail novel.html'];
test('saved Sakura metadata: author, taxonomy, precision, unknown totals and canonical chapter ownership', async () => {
  const html = await readFile(files[0]!, 'utf8');
  const m = parseNovelMetadata(html, series);
  a.equal(m.author_name, '에르훗');
  a.equal(m.publication_year, 2023);
  a.equal(m.declared_chapter_count, null);
  a.equal(m.declared_chapter_count_raw, '? Chapter');
  a.equal(m.genres.length, 5);
  a.equal(m.tags.length, 17);
  a.equal(m.rating_value, '4.1');
  a.equal(m.rating_max, '10');
  a.equal(m.rating_count, null);
  a.equal(m.bookmark_count, '66');
  a.equal(m.content_language, 'id');
  a.equal(m.source_language, 'en-US');
  const pub = pagePublication(await readFile(files[1]!, 'utf8'), chapter);
  a.equal(pub.source_published_at, '2025-02-04T09:31:29.000Z');
  a.equal(pub.source_updated_at, '2025-02-04T10:28:18.000Z');
  a.equal(pub.uploader_name, 'Sakuranovel');
  a.equal(parseDate('04/02/2025'), '2025-02-04');
  a.equal(parseDate('31/02/2025'), null);
  a.equal(parseDate('2023'), null);
  a.throws(
    () =>
      parseNovelMetadata(html, series.replace('entomologist-in-sichuan-tang-clan', 'different')),
    /Canonical/,
  );
});
test('real saved pages feed reusable source and sync service offline; complete content is resumed and failed refresh preserved', async (t) => {
  const root = await temp(t),
    browser = await SavedPagesBrowser.openFiles(files),
    source = new SakuraCatalogSource(browser);
  const snapshot = await source.discover(series);
  a.equal(snapshot.chapters.length, 46);
  a.equal(snapshot.chapters.find((c) => c.url === chapter)?.listed_published_date, '2025-02-04');
  validateSnapshot(snapshot);
  const saved = new Map<string, StoredContent>();
  let errors = 0;
  let inventorySaved = false;
  const repo: CatalogRepository = {
    getSyncState: async () =>
      inventorySaved
        ? {
            coverSourceUrl: null,
            cover: null,
            chapters: snapshot.chapters.map((c) => ({
              id: c.id,
              url: c.url,
              rawLabel: c.rawLabel,
              listedDate: c.listed_published_date,
              current: true,
              retryRequired: false,
              complete: saved.has(c.id),
            })),
          }
        : null,
    saveInventory: async () => {
      inventorySaved = true;
    },
    hasContent: async (id) => saved.has(id),
    saveContent: async (_novel, ref, c) => {
      saved.set(ref.id, c);
    },
    recordFailure: async () => {
      errors++;
    },
  };
  const readChapter = source.chapter.bind(source);
  source.chapter = async (ref) => {
    const page = await readChapter(ref);
    page.raw.html +=
      '<p>Text after illustration.</p><img src="https://pbs.twimg.com/blocked.png"/><picture><img src="http://unavailable.example/image.png"/></picture><img/>';
    return page;
  };
  const requests: string[] = [];
  const service = new CatalogSyncService(
    repo,
    source,
    new WebpAssets(root, (u) => {
      requests.push(u);
      return source.asset(u);
    }),
    () => {},
  );
  const options = { chapterUrls: new Set([chapter]) };
  a.equal((await service.sync(series, options)).saved, 1);
  const content = [...saved.values()][0]!;
  a.match(content.content_text, /\n\n/);
  a.ok(content.content_text.length > 500);
  a.doesNotMatch(content.content_html, /<script|<iframe|<form/);
  a.equal(content.images.length, 0);
  a.doesNotMatch(content.content_html, /<img|<picture|pbs\.twimg/);
  a.match(content.content_text, /Text after illustration/);
  a.deepEqual(requests, [snapshot.novel.cover_source_url]);
  a.equal((await service.sync(series, options)).skipped, 1);
  source.chapter = async () => {
    throw new Error('fixture failure');
  };
  await a.rejects(service.sync(series, { ...options, refresh: true }));
  a.equal(errors, 1);
  a.equal(saved.size, 1);
  a.equal([...saved.values()][0]!.content_hash, content.content_hash);
  const bad = structuredClone(snapshot);
  bad.novel.title = '長'.repeat(513);
  a.throws(() => validateSnapshot(bad), /title/);
});
test('WebP assets keep dimensions, deduplicate, verify disk integrity; sanitizer uses WebP without loosening PNG default', async (t) => {
  const root = await temp(t);
  let loads = 0;
  const input = await sharp({ create: { width: 8, height: 6, channels: 4, background: '#336699' } })
    .png()
    .toBuffer();
  const manager = new WebpAssets(root, async () => {
    loads++;
    return input;
  });
  const asset = await manager.put('https://sakuranovel.id/image.png');
  a.equal(asset.width, 8);
  a.equal(asset.height, 6);
  a.equal(asset.mime_type, 'image/webp');
  a.ok(await manager.verify(asset));
  a.equal((await manager.put('https://sakuranovel.id/image.png')).id, asset.id);
  a.equal(loads, 1);
  const { sanitize, validateContent } = await import('../src/modules/content/sanitizer.js');
  const out = await sanitize(
    '<p>Original</p><img src="/image.png" alt="A"/>',
    series,
    {
      add: async (url) => {
        const image = await manager.put(url);
        return { path: image.storage_key, mime: image.mime_type, digest: image.id };
      },
    },
    'webp',
  );
  validateContent(out.content, 'webp');
  a.throws(() => validateContent(out.content));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(`${root}/${asset.storage_key}`, 'corrupt');
  a.equal(await manager.verify(asset), false);
  a.equal((await manager.put('https://sakuranovel.id/image.png')).id, asset.id);
  a.ok(await manager.verify(asset));
});
test('catalog pagination follows observed links and refuses loops, off-list pagination and dynamic partial inventory', () => {
  const html =
    '<main><h2>Novel List</h2><div class="novellist"><div class="novellist-nav"><a href="#A">A</a></div></div><div class="novellist-blc"><ul><li><a class="series" href="/series/a/">A</a></li><li><a class="series" href="/series/a/">A duplicate</a></li></ul></div><nav class="pagination"><span class="current">1</span><a class="next" rel="next" href="/daftar-novel/page/2/">Next</a></nav></main>';
  const result = parseCatalogList(html, 'https://sakuranovel.id/daftar-novel/');
  a.equal(result.links.length, 1);
  a.equal(result.next, 'https://sakuranovel.id/daftar-novel/page/2/');
  a.throws(
    () =>
      parseCatalogList(
        html.replace('/daftar-novel/page/2/', '/genre/action/'),
        'https://sakuranovel.id/daftar-novel/',
      ),
    /keluar/,
  );
  a.throws(
    () =>
      parseCatalogList(
        html.replace('</main>', '<button class="load-more">more</button></main>'),
        'https://sakuranovel.id/daftar-novel/',
      ),
    /dinamis/,
  );
  a.throws(
    () => parseCatalogList('<p>challenge</p>', 'https://sakuranovel.id/daftar-novel/'),
    /tidak ditemukan/,
  );
});
test('PostgreSQL configuration has explicit TLS verification and validates connection limits without exposing credentials', async () => {
  await a.rejects(databaseConfig({}), /DATABASE_URL/);
  const base = { DATABASE_URL: 'postgresql://example:secret@localhost/catalog' };
  const config = await databaseConfig(base);
  a.equal(config.ssl, false);
  a.equal(config.max, 4);
  a.deepEqual((await databaseConfig({ ...base, DATABASE_SSL: 'verify-full' })).ssl, {
    rejectUnauthorized: true,
  });
  await a.rejects(databaseConfig({ ...base, PGPOOL_MAX: '0' }), /PGPOOL_MAX/);
  await a.rejects(
    databaseConfig({ ...base, DATABASE_URL: base.DATABASE_URL + '?sslmode=require' }),
    /DATABASE_SSL/,
  );
});

test('actual alphabet catalog: 360 source URLs, local A-Z anchors, scoped inventory and URL-based identity', async () => {
  const html = await readFile('examples/daftar sakura novel .html', 'utf8');
  const url = 'https://sakuranovel.id/daftar-novel/';
  const page = parseCatalogList(html, url);
  a.equal(page.links.length, 360);
  a.equal(new Set(page.links).size, 360);
  a.equal(page.next, null);
  a.equal(page.links[0], 'https://sakuranovel.id/series/osananajimi-ga-hoshi/');
  a.equal(page.links.at(-1), 'https://sakuranovel.id/series/yuusha-party/');
  a.ok(
    page.links.includes('https://sakuranovel.id/series/yuusha-party-wo-oidasareta-kiyoubinbou/'),
  );
  a.ok(page.links.includes('https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/'));
  const $ = load(html);
  $('body').append(
    '<div class="related"><a href="https://sakuranovel.id/series/outside-list/">Related</a></div><a class="next" rel="next" href="https://sakuranovel.id/not-catalog/">Ad next</a>',
  );
  a.deepEqual(parseCatalogList($.html(), url), page);
  $('.novellist-blc').last().find('ul').append($('.novellist-blc li').first().clone());
  a.deepEqual(parseCatalogList($.html(), url), page);
  $('.novellist-blc a.series').first().attr('href', 'https://example.com/series/wrong/');
  a.throws(() => parseCatalogList($.html(), url), /sakuranovel/);
  a.throws(
    () => parseCatalogList('<main><a href="/series/related/">Related only</a></main>', url),
    /tidak ditemukan/,
  );
  a.throws(
    () => parseCatalogList(html.replace('/daftar-novel/#A', '/daftar-novel/?letter=A'), url),
    /alfabet/,
  );
});

test('source definition rejects cross-site inventories before persistence', async () => {
  const browser = await SavedPagesBrowser.openFiles(files);
  const snapshot = await new SakuraCatalogSource(browser).discover(series);
  a.equal(snapshot.source.id, 'sakuranovel');
  validateSnapshot(snapshot);
  const mismatch = structuredClone(snapshot);
  mismatch.source.base_url = 'https://other.example/';
  a.throws(() => validateSnapshot(mismatch), /situs sumber/);
  const invalid = structuredClone(snapshot);
  invalid.source.id = 'bad source';
  a.throws(() => validateSnapshot(invalid), /ID sumber/);
});

test('saved chapter import ignores unavailable local illustrations before reading their paths', async (t) => {
  const { writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const root = await temp(t);
  const file = join(root, 'chapter.html');
  await writeFile(
    file,
    `<html><head><link rel="canonical" href="${chapter}"/></head><body><div id="chapter-content"><p>Keep all narrative.</p><img src="./missing-file.jpg"/><picture><img src="../outside.jpg"/></picture><p>After illustration.</p></div></body></html>`,
  );
  const browser = await SavedPagesBrowser.openFiles([file]);
  const html = browser.pages.get(chapter)!;
  a.doesNotMatch(html, /<img|<picture/);
  a.match(html, /Keep all narrative/);
  a.match(html, /After illustration/);
});
