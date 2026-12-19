import test from 'node:test';
import a from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pageDiagnostics } from '../src/modules/sources/diagnostics.js';
import { SakuraSource } from '../src/modules/sources/sakuranovel/source.js';
import { waitForPage } from '../src/modules/browser/verification.js';
import { AppError } from '../src/shared/errors.js';
import { readJson } from '../src/shared/filesystem.js';
import { temp } from './helpers.js';
const url = 'https://sakuranovel.id/series/synthetic/';
test('diagnostics reports DOM shape while omitting narrative, scripts, form values and URL queries', () => {
  const html =
    '<title>Synthetic Series</title><h2 class="series-title">Synthetic</h2><div class="series-chapter"><h2>Chapter List</h2><ul class="series-chapterlists"><li><a href="/c0/?signed=SECRET_QUERY">Chapter 0</a></li></ul></div><div id="chapter-content"><p>SECRET_NARRATIVE</p><h3>SECRET_HEADING</h3></div><script>SECRET_SCRIPT</script><form><input value="SECRET_FORM"></form>';
  const report = pageDiagnostics(
    html,
    url + '?signed=SECRET_URL',
    'series',
    'Judul seri tidak ditemukan.',
  );
  const json = JSON.stringify(report);
  for (const value of [
    'SECRET_QUERY',
    'SECRET_NARRATIVE',
    'SECRET_HEADING',
    'SECRET_SCRIPT',
    'SECRET_FORM',
    'SECRET_URL',
  ])
    a.ok(!json.includes(value), value);
  a.equal(report.counts.h1, 0);
  a.equal(report.counts['.series-chapter ul.series-chapterlists a[href]'], 1);
  a.equal(report.chapter.paragraphs, 1);
  a.equal(report.sampleLinks[0]!.path, 'https://sakuranovel.id/c0/');
});
test('source preserves exact parser failure and saves report automatically', async (t) => {
  const root = await temp(t);
  const html =
    '<h2>Synthetic Series</h2><div class="series-chapter"><h2>Chapter List</h2><ul class="series-chapterlists"><a href="/c0/">Chapter 0</a></ul></div>';
  const browser = {
    navigate: async (_url: string, ready: (h: string) => boolean) => {
      a.equal(ready(html), false);
      throw new AppError('Struktur halaman tidak dikenal atau konten belum lengkap.');
    },
    asset: async () => Buffer.alloc(0),
    close: async () => {},
  };
  const source = new SakuraSource(url, browser, root);
  await a.rejects(source.discover(), /Parser seri: Judul seri tidak ditemukan.*Diagnostik:/);
  const [file] = await readdir(join(root, 'diagnostics'));
  a.ok(file);
  const report = await readJson<any>(join(root, 'diagnostics', file));
  a.equal(report.reason, 'Judul seri tidak ditemukan.');
  a.equal(report.counts.h1, 0);
});
test('readiness polls existing DOM for late content and stops with bounded timeout on unknown markup', async () => {
  let clock = 0,
    reads = 0;
  const page = {
    content: async () => {
      reads++;
      return reads < 3 ? '<main>Loading</main>' : '<main id="ready">Loaded</main>';
    },
    url: () => url,
    isClosed: () => false,
  };
  const html = await waitForPage(
    page,
    url,
    (h) => h.includes('id="ready"'),
    async () => {},
    async () => {},
    async () => {
      clock += 1000;
    },
    undefined,
    3000,
    () => clock,
  );
  a.match(html, /Loaded/);
  a.equal(reads, 3);
  clock = 0;
  await a.rejects(
    waitForPage(
      { ...page, content: async () => '<main>Unknown</main>' },
      url,
      () => false,
      async () => {},
      async () => {},
      async () => {
        clock += 1000;
      },
      undefined,
      3000,
      () => clock,
    ),
    /setelah menunggu DOM/,
  );
  a.equal(clock, 3000);
});
