import test from 'node:test';
import a from 'node:assert/strict';
import { writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { LocalSource } from '../src/modules/sources/local/source.js';
import { parseSeries, parseChapter } from '../src/modules/sources/sakuranovel/parser.js';
import { Assets, assetBytes } from '../src/modules/content/filesystem-assets.js';
import { sanitize, validateContent } from '../src/modules/content/sanitizer.js';
import { browserPolicy } from '../src/modules/browser/policy.js';
import { sourceUrl } from '../src/modules/sources/sakuranovel/url.js';
import { canonical } from '../src/shared/urls.js';
import { atomicJson } from '../src/shared/filesystem.js';
import { temp, book } from './helpers.js';
const url = 'https://sakuranovel.id/series/synthetic/';
const series = (entries: string) =>
  `<html lang="id"><h1>Uji</h1><div class="series-chapter"><h2>Chapter List</h2><ul class="series-chapterlists">${entries}</ul></div></html>`;
test('URL guards stay active; runtime browser config needs no permission file', () => {
  for (const u of [
    'http://sakuranovel.id/series/x/',
    'https://evil.test/series/x/',
    'https://a:b@sakuranovel.id/series/x/',
    'file:///x',
    'https://localhost/series/x/',
    'https://sakuranovel.id/other/',
  ])
    a.throws(() => sourceUrl(u, true));
  const policy = browserPolicy(url);
  a.equal(policy.minDelayMs, 3000);
  a.deepEqual(policy.assets.hosts, ['*', 'sakuranovel.id']);
  a.deepEqual(browserPolicy(url, ['cdn.example.com']).assets.hosts, [
    '*',
    'sakuranovel.id',
    'cdn.example.com',
  ]);
  a.throws(() => browserPolicy(url, ['localhost']));
});
test('AC03 list scope canonical URL dedup identity, meaningful query preserved', () => {
  const p = parseSeries(
    series('<a href="/c/?utm_source=x#fragment">Chapter 0</a><a href="/c/">Chapter 0</a>') +
      '<a href="/advert">Ad</a>',
    url,
  );
  a.equal(p.refs.length, 2);
  a.equal(p.refs[0]!.id, p.refs[1]!.id);
  a.equal(
    canonical('https://sakuranovel.id/c/?part=2&utm_source=x#x'),
    'https://sakuranovel.id/c/?part=2',
  );
});
test('AC06 pagination/load more abnormal stop explicitly', () => {
  a.throws(
    () =>
      parseSeries(
        series('<a href="/c/">Chapter 1</a><button class="load-more">More</button>'),
        url,
      ),
    /dinamis/,
  );
  a.throws(() => parseSeries('<h1>Uji</h1><a href="/c/">Chapter 1</a>', url), /Daftar/);
});
test('AC12 sanitizer preserves long paragraphs emphasis Unicode, removes scripts and dangerous attributes', async (t) => {
  const root = await temp(t),
    manager = new Assets(root, async () => {
      throw new Error('No requests');
    });
  const html =
    Array.from(
      { length: 146 },
      (_, i) => `<p onclick="bad()">Paragraf ${i} &amp; 日本語 <em>é</em><br/>Baris</p>`,
    ).join('') +
    '<script>bad()</script><nav>Next</nav><blockquote><strong>Penutup</strong></blockquote>';
  const out = await sanitize(html, 'file:///synthetic.xhtml', manager);
  a.equal((out.content.match(/<p>/g) ?? []).length, 146);
  a.match(out.content, /<em>é<\/em>/);
  a.match(out.content, /日本語/);
  a.doesNotMatch(out.content, /onclick|script|bad\(\)|Next/);
  validateContent(out.content);
});
test('AC13 wrong chapter/error/empty/truncation/preview rejected, real short chapter accepted', () => {
  const ref = book().chapters[0]!;
  a.throws(
    () =>
      parseChapter('<h2 class="title-chapter">Wrong</h2><div id="chapter-content">Text</div>', ref),
    /judul/,
  );
  for (const h of ['', '<p>Access denied</p>', '<p>[truncated]</p>'])
    a.throws(() => validateContent(h));
  validateContent('<p>Tamat.</p>');
  a.throws(
    () =>
      parseChapter(
        `<h2 class="title-chapter">${ref.rawLabel}</h2><div id="chapter-content">Isi</div><div class="page-links">2</div>`,
        ref,
      ),
    /pagination/,
  );
});
test('AC15 mandatory image offline hash/MIME and missing image failure', async (t) => {
  const root = await temp(t),
    png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
  const manager = new Assets(root, async () => png);
  const out = await sanitize(
    '<p>Ilustrasi</p><img src="image.png" onerror="bad"/>',
    'file:///synthetic.xhtml',
    manager,
  );
  a.equal(out.assets.length, 1);
  a.match(out.content, /src="assets\/[a-f0-9]{64}\.png"/);
  await assetBytes(root, out.assets[0]!);
  await a.rejects(
    sanitize(
      '<p>Isi</p><img src="missing.png"/>',
      'file:///synthetic.xhtml',
      new Assets(root, async () => {
        throw new Error('missing');
      }),
    ),
    /missing/,
  );
  await a.rejects(new Assets(root, async () => Buffer.from('not image')).add('x'), /Ilustrasi/);
});
test('AC20 local source never fetches remote, confines symlinks and supports XHTML', async (t) => {
  const root = await temp(t);
  await writeFile(
    join(root, 'c.xhtml'),
    '<html xmlns="http://www.w3.org/1999/xhtml"><body><article><p>Konten sendiri.</p></article></body></html>',
  );
  const input = {
    version: 1,
    id: 'local-test',
    title: 'Test',
    rights: { statement: 'Tulisan saya' },
    chapters: [{ id: 'c0', label: 'Chapter 0', file: 'c.xhtml', selector: 'article' }],
  };
  await atomicJson(join(root, 'input.json'), input);
  const source = await LocalSource.open(join(root, 'input.json')),
    m = await source.discover();
  a.match((await source.chapter(m.chapters[0]!)).html, /Konten sendiri/);
  await a.rejects(source.asset('https://remote.test/x.png'), /jaringan/);
  const outside = await temp(t);
  await writeFile(join(outside, 'outside.html'), 'private');
  await symlink(join(outside, 'outside.html'), join(root, 'escape.html'));
  input.chapters[0]!.file = 'escape.html';
  await atomicJson(join(root, 'input.json'), input);
  await a.rejects(
    (await LocalSource.open(join(root, 'input.json'))).discover(),
    /direktori manifest/,
  );
});

test('AC03/06 complete discovery deduplicates canonical URL and records duplicates; repeated pages fail', async () => {
  const { SakuraSource } = await import('../src/modules/sources/sakuranovel/source.js');
  const duplicate = series(
    '<a href="/c0/">Chapter 0</a><a href="/c0/#x">Chapter 0</a><a href="/c1/">Chapter 1</a>',
  );
  const browser = {
    navigate: async () => duplicate,
  } as unknown as import('../src/modules/browser/playwright.browser.js').VisibleBrowser;
  const s = new SakuraSource(url, browser);
  const m = await s.discover();
  a.equal(m.chapters.length, 2);
  a.equal(s.lastDiscovery.duplicateUrls, 1);
  const repeated =
    series('<a href="/c0/">Chapter 0</a>') +
    `<div class="series-pagination"><a rel="next" href="${url}">Next</a></div>`;
  const loop = new SakuraSource(url, {
    navigate: async () => repeated,
  } as unknown as import('../src/modules/browser/playwright.browser.js').VisibleBrowser);
  await a.rejects(loop.discover(), /Pagination berulang/);
});

test('observed Sakura layout: h2 series titles without h1; date spans excluded from chapter labels', () => {
  const html =
    '<title>Baca Novel Synthetic - Sakuranovel</title><div class="series-title"><h2>Synthetic Novel</h2></div><div class="series-title"><h2>Synthetic Novel</h2></div>' +
    series(
      '<li><div class="flexch-infoz"><a href="/c0/"><span>Synthetic Novel Chapter 0 Bahasa Indonesia</span><span class="date">21/09/2025</span></a></div></li>',
    ).replace('<h1>Uji</h1>', '');
  const parsed = parseSeries(html, url);
  a.equal(parsed.title, 'Synthetic Novel');
  a.equal(parsed.refs[0]!.rawLabel, 'Synthetic Novel Chapter 0 Bahasa Indonesia');
  a.deepEqual(parsed.refs[0]!.numberCandidates, ['0']);
  a.throws(
    () => parseSeries(html.replace('<h2>Synthetic Novel</h2>', '<h2>Different Series</h2>'), url),
    /Judul seri ambigu/,
  );
});
