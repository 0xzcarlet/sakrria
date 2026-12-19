import test from 'node:test';
import a from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Checkpoint, prepare, collect, cachedChapters, status } from '../src/app/workflows.js';
import { retry, httpError } from '../src/shared/runtime.js';
import { readJson, atomicJson } from '../src/shared/filesystem.js';
import { AppError } from '../src/shared/errors.js';
import { type Manifest } from '../src/modules/novel/models.js';
import { FakeSource, temp } from './helpers.js';
const silent = () => {};
test('AC09 retry exact backoff, Retry-After, no retry for denial', async () => {
  const delays: number[] = [];
  let tries = 0;
  const out = await retry(
    async () => {
      if (tries++ < 3) throw httpError(503);
      return 7;
    },
    silent,
    async (ms) => {
      delays.push(ms);
    },
  );
  a.equal(out, 7);
  a.deepEqual(delays, [5000, 15000, 45000]);
  let count = 0;
  await a.rejects(
    retry(
      async () => {
        count++;
        throw httpError(403);
      },
      silent,
      async () => {},
    ),
  );
  a.equal(count, 1);
  const many: number[] = [];
  await a.rejects(
    retry(
      async () => {
        throw httpError(429, '70');
      },
      silent,
      async (ms) => {
        many.push(ms);
      },
    ),
  );
  a.deepEqual(many, [70000, 70000, 70000]);
});
test('AC10 interruption resumes same snapshot; corrupt cache only refetches affected item; refresh refetches all', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp);
  s.failAt = m.chapters[1]!.id;
  await a.rejects(collect(s, root, m, cp, silent, { output: join(root, 'book.epub') }));
  const first = m.chapters[0]!.id;
  s.calls = [];
  s.failAt = undefined;
  await writeFile(join(root, 'checkpoint.json'), 'corrupt checkpoint');
  const resumed = await prepare(s, root, {}, cp);
  a.equal(resumed.discoveredAt, m.discoveredAt);
  await collect(s, root, resumed, cp, silent, { output: join(root, 'book.epub') });
  a.ok(!s.calls.includes(first));
  a.equal((await status(root)).state, 'COMPLETE');
  await writeFile(join(root, 'chapters', `${first}.json`), 'bad');
  a.notEqual((await status(root)).state, 'COMPLETE');
  s.calls = [];
  await collect(s, root, resumed, cp, silent, { output: join(root, 'book.epub'), overwrite: true });
  a.deepEqual(s.calls, [first]);
  s.calls = [];
  await new Promise((r) => setTimeout(r, 5));
  s.m.discoveredAt = new Date().toISOString();
  const refreshed = await prepare(s, root, { refresh: true }, cp);
  await collect(s, root, refreshed, cp, silent, {
    output: join(root, 'book.epub'),
    overwrite: true,
  });
  a.equal(s.calls.length, 3);
});
test('AC11 inventory changed stops finalization and cache build refuses missing/corrupt entries', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp);
  s.changed = true;
  await a.rejects(
    collect(s, root, m, cp, silent, { output: join(root, 'never.epub') }),
    /Inventory berubah/,
  );
  await writeFile(join(root, 'chapters', `${m.chapters[1]!.id}.json`), '{}');
  await a.rejects(cachedChapters(root, m), /Cache tidak valid/);
});
test('AC14 duplicate narrative requires review; no output or silent dropping', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root);
  s.chapter = async () => ({ html: '<p>Narasi sama pada dua URL.</p>' });
  const m = await prepare(s, root, {}, cp);
  await a.rejects(
    collect(s, root, m, cp, silent, { output: join(root, 'never.epub') }),
    (e) => e instanceof AppError && e.exitCode === 3,
  );
  const saved = await readJson<Manifest>(join(root, 'manifest.json'));
  a.equal(saved.orderStatus, 'needs_review');
  a.ok(saved.issues.some((i) => i.type === 'duplicate_content'));
});

test('post-collection review can resolve duplicate content and reuse all valid chapter caches', async (t) => {
  const { reviewTemplate } = await import('../src/modules/novel/order.js');
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root);
  let calls = 0;
  s.chapter = async () => {
    calls++;
    return { html: '<p>Pengulangan disengaja pada sumber sintetis.</p>' };
  };
  const m = await prepare(s, root, {}, cp);
  await a.rejects(collect(s, root, m, cp, silent, { output: join(root, 'reviewed.epub') }));
  const saved = await readJson<Manifest>(join(root, 'manifest.json')),
    review = reviewTemplate(saved);
  review.conflictResolutions.forEach(
    (r) => (r.evidence = 'Diverifikasi sebagai pengulangan sengaja di sumber.'),
  );
  const revised = await prepare(s, root, { review }, cp);
  await collect(s, root, revised, cp, silent, { output: join(root, 'reviewed.epub') });
  a.equal(calls, 3);
});

test('local file changes invalidate snapshot; no mixed version output', async (t) => {
  const { LocalSource } = await import('../src/modules/sources/local/source.js');
  const root = await temp(t);
  await writeFile(
    join(root, 'c.html'),
    '<article id="chapter-content"><p>Versi satu.</p></article>',
  );
  await atomicJson(join(root, 'input.json'), {
    version: 1,
    id: 'fresh',
    title: 'Fresh',
    rights: { statement: 'Milik sendiri' },
    chapters: [{ id: 'c0', label: 'Chapter 0', file: 'c.html' }],
  });
  const s = await LocalSource.open(join(root, 'input.json')),
    cp = new Checkpoint(join(root, 'cache')),
    m = await prepare(s, cp.root, {}, cp);
  await writeFile(
    join(root, 'c.html'),
    '<article id="chapter-content"><p>Versi baru.</p></article>',
  );
  await a.rejects(
    collect(s, cp.root, m, cp, silent, { output: join(root, 'mixed.epub') }),
    /File lokal berubah/,
  );
});

test('unexpected next/prev stops collection immediately after caching the current valid chapter', async (t) => {
  const root = await temp(t),
    s = new FakeSource(),
    cp = new Checkpoint(root),
    m = await prepare(s, root, {}, cp);
  s.chapter = async (ref) => {
    s.calls.push(ref.id);
    return { html: `<p>Original ${ref.id}</p>`, next: 'https://sakuranovel.id/unexpected/' };
  };
  await a.rejects(
    collect(s, root, m, cp, silent, { output: join(root, 'never.epub') }),
    /Review diperlukan/,
  );
  a.equal(s.calls.length, 1);
  a.equal(cp.state, 'NEEDS_REVIEW');
});
