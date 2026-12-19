import test from 'node:test';
import a from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, zipSync, unzipSync } from 'fflate';
import { prepare, collect, Checkpoint } from '../src/app/workflows.js';
import { validateEpub } from '../src/modules/epub/validator.js';
import { publishEpub } from '../src/modules/epub/filesystem-output.js';
import { reviewTemplate } from '../src/modules/novel/order.js';
import { book, FakeSource, temp } from './helpers.js';
test('AC02/19 1200 synthetic chapters one EPUB, first/middle/last text and TOC intact', async (t) => {
  const root = await temp(t),
    s = new FakeSource(book(Array.from({ length: 1200 }, (_, i) => `Chapter ${1199 - i}`))),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp),
    output = join(root, 'book.epub');
  await collect(s, root, m, cp, () => {}, { output });
  const files = validateEpub(await readFile(output));
  a.equal(Object.keys(files).filter((n) => /chapter-\d+\.xhtml$/.test(n)).length, 1200);
  for (const n of [1, 600, 1200])
    a.match(
      strFromU8(files[`OEBPS/chapter-${String(n).padStart(6, '0')}.xhtml`]!),
      /Paragraf kedua/,
    );
});
test('AC16 invalid XML, references, spine/nav and ZIP rejected', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp);
  await collect(s, root, m, cp, () => {}, { output: join(root, 'book.epub') });
  const bytes = await readFile(join(root, 'book.epub')),
    files = unzipSync(bytes);
  const zip = (f: Record<string, Uint8Array>) =>
    zipSync({
      mimetype: [f.mimetype!, { level: 0 }],
      ...Object.fromEntries(Object.entries(f).filter(([n]) => n !== 'mimetype')),
    });
  for (const value of ['<bad>', '<html><img src="https://remote.test/x.png" /></html>']) {
    const bad = { ...files, 'OEBPS/nav.xhtml': strToU8(value) };
    a.throws(() => validateEpub(zip(bad)));
  }
  const bad = {
    ...files,
    'OEBPS/nav.xhtml': strToU8(
      strFromU8(files['OEBPS/nav.xhtml']!).replace('chapter-000001', 'chapter-000002'),
    ),
  };
  a.throws(() => validateEpub(zip(bad)), /nav\/spine/);
  a.throws(() => validateEpub(Buffer.from('invalid')));
});
test('AC17 output existing protected, overwrite only after validation', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp);
  const path = join(root, 'book.epub');
  await collect(s, root, m, cp, () => {}, { output: path });
  const old = await readFile(path);
  await a.rejects(publishEpub(path, old));
  await a.rejects(publishEpub(path, Buffer.from('bad'), true));
  a.deepEqual(await readFile(path), old);
  await publishEpub(path, old, true);
});
test('AC18 confirmed source gaps suffix output and include source note', async (t) => {
  const root = await temp(t),
    s = new FakeSource(book(['Chapter 1', 'Chapter 3'])),
    cp = new Checkpoint(root),
    r = reviewTemplate(s.m);
  r.conflictResolutions.forEach((x) => (x.evidence = 'Diverifikasi dari sumber sintetis'));
  r.acceptedSourceGaps = s.m.issues
    .filter((i) => i.type === 'gap')
    .map((i) => ({ label: i.detail, evidence: 'Tidak tersedia di sumber' }));
  const m = await prepare(s, root, { review: r }, cp);
  const out = await collect(s, root, m, cp, () => {}, { output: join(root, 'gap.epub') });
  a.match(out, /-source-incomplete.epub$/);
  const files = validateEpub(await readFile(out));
  a.match(strFromU8(files['OEBPS/title.xhtml']!), /Sumber tidak lengkap/);
});
