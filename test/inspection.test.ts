import test from 'node:test';
import a from 'node:assert/strict';
import { book, temp } from './helpers.js';
import { approve, audit, reviewTemplate, validateManifest } from '../src/order.js';
import {
  parseEvidence,
  resolveFromEvidence,
  inspectOrder,
  evidenceDigest,
} from '../src/inspection.js';
import { Checkpoint } from '../src/pipeline.js';
const mock = (m: ReturnType<typeof book>) => {
  const candidate = audit(m).candidate;
  return candidate.map((c, i) =>
    parseEvidence(
      `<h2 class="title-chapter">${c.rawLabel}</h2><div id="chapter-content"><p>Original fixture ${i}</p></div>${candidate[i - 1] ? `<a rel="prev" href="${candidate[i - 1]!.url}">Prev</a><a rel="prev" href="${candidate[i - 1]!.url}">Prev duplicate widget</a>` : ''}${candidate[i + 1] ? `<a rel="next" href="${candidate[i + 1]!.url}">Next</a>` : ''}`,
      c,
      m.inventoryFingerprint,
    ),
  );
};
test('audit v2 includes ambiguous candidate coverage instead of manufacturing a long missing range', () => {
  const m = book([
    'Chapter 6',
    'Chapter 5 Chapter 4',
    'Chapter 4 Chapter 3',
    'Chapter 3 Chapter 2',
    'Chapter 2',
    'Chapter 1',
  ]);
  a.ok(!m.issues.some((i) => i.type === 'gap'));
  a.ok(m.issues.some((i) => i.type === 'multi_number'));
  a.ok(m.issues.some((i) => i.type === 'duplicate_number'));
});
test('candidate label gap resolved by direct next/prev evidence does not claim a missing source chapter', () => {
  const m = book(['Chapter 1', 'Chapter 3']),
    e = mock(m),
    r = resolveFromEvidence(m, e);
  a.equal(r.conflictResolutions[0]!.disposition, 'numbering_only');
  a.equal(r.acceptedSourceGaps.length, 0);
  approve(m, r);
  validateManifest(m);
  a.equal(m.sourceCompleteness, 'verified_available_inventory');
  const stale = { ...r, auditFingerprint: 'old' };
  a.throws(() => approve(structuredClone(m), stale), /basi/);
});
test('evidence missing, conflicting, corrupt or belonging to another snapshot cannot auto approve', () => {
  const m = book(['Chapter 1', 'Chapter 1', 'Chapter 2']);
  a.throws(() => resolveFromEvidence(m, []), /belum membuktikan/);
  const evidence = mock(m);
  evidence[0]!.next = 'https://sakuranovel.id/wrong/';
  evidence[0]!.digest = evidenceDigest(evidence[0]!);
  a.throws(() => resolveFromEvidence(m, evidence), /belum membuktikan/);
  evidence[0]!.digest = 'bad';
  a.throws(() => resolveFromEvidence(m, evidence), /rusak/);
});
test('inspection checkpoint resumes without revisiting verified evidence', async (t) => {
  const root = await temp(t),
    m = book(['Chapter 1', 'Chapter 1', 'Chapter 2']),
    e = mock(m);
  let calls = 0;
  const source = {
    inspect: async (ref: any) => {
      calls++;
      return e.find((x) => x.chapterId === ref.id)!;
    },
  };
  await inspectOrder(source, root, m, new Checkpoint(root), () => {});
  a.equal(calls, 3);
  await inspectOrder(source, root, m, new Checkpoint(root), () => {});
  a.equal(calls, 3);
});

test('evidence review, smoke cache and full collector work together without refetching smoke chapters', async (t) => {
  const { FakeSource } = await import('./helpers.js');
  const { smokeCollect, collect, status } = await import('../src/pipeline.js');
  const { join } = await import('node:path');
  const root = await temp(t),
    m = book(['Chapter 0', 'Chapter 1', 'Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4']),
    evidence = mock(m),
    cp = new Checkpoint(root),
    source = new FakeSource(m);
  await inspectOrder(
    { inspect: async (ref) => evidence.find((e) => e.chapterId === ref.id)! },
    root,
    m,
    cp,
    () => {},
  );
  await smokeCollect(source, root, m, cp, () => {});
  const before = [...source.calls];
  a.ok(before.length > 0);
  await collect(source, root, m, cp, () => {}, { output: join(root, 'full.epub') });
  a.equal(source.calls.length, m.chapters.length);
  for (const id of before) a.equal(source.calls.filter((x) => x === id).length, 1);
  a.equal((await status(root)).state, 'COMPLETE');
});

test('finish visits all chapters once in contiguous reading order and builds entirely from that cache', async (t) => {
  const { FakeSource } = await import('./helpers.js');
  const { collect } = await import('../src/pipeline.js');
  const { join } = await import('node:path');
  const root = await temp(t),
    m = book([
      'Chapter 5',
      'Chapter 4',
      'Chapter 3',
      'Chapter 2',
      'Chapter 1',
      'Chapter 1',
      'Chapter 0',
    ]),
    entries = mock(m),
    visits: string[] = [],
    source = new FakeSource(m),
    cp = new Checkpoint(root);
  const scanner = {
    inspect: async (ref: any) => entries.find((e) => e.chapterId === ref.id)!,
    asset: async () => Buffer.alloc(0),
    inspectAndRead: async (ref: any) => {
      visits.push(ref.id);
      const e = entries.find((e) => e.chapterId === ref.id)!;
      return {
        evidence: e,
        raw: { html: `<p>Original narrative for ${ref.id}.</p>`, next: e.next, prev: e.prev },
      };
    },
  };
  await inspectOrder(scanner, root, m, cp, () => {}, undefined, { cacheContent: true });
  a.deepEqual(
    visits,
    audit(m).candidate.map((c) => c.id),
  );
  a.equal(visits.length, 7);
  await collect(source, root, m, cp, () => {}, { output: join(root, 'ordered.epub') });
  a.equal(source.calls.length, 0);
});

test('resume scans remaining chapters in order and recovers metadata from valid content cache', async (t) => {
  const { join } = await import('node:path');
  const { rm } = await import('node:fs/promises');
  const root = await temp(t),
    m = book(['Chapter 3', 'Chapter 2', 'Chapter 1', 'Chapter 1', 'Chapter 0']),
    entries = mock(m),
    refs = audit(m).candidate,
    visits: string[] = [],
    cp = new Checkpoint(root);
  let fail = true;
  const scanner = {
    inspect: async (ref: any) => entries.find((e) => e.chapterId === ref.id)!,
    asset: async () => Buffer.alloc(0),
    inspectAndRead: async (ref: any) => {
      if (fail && ref.id === refs[2]!.id) throw new Error('Synthetic stop');
      visits.push(ref.id);
      const e = entries.find((e) => e.chapterId === ref.id)!;
      return {
        evidence: e,
        raw: { html: `<p>Original ${ref.id}</p>`, next: e.next, prev: e.prev },
      };
    },
  };
  await a.rejects(
    inspectOrder(scanner, root, m, cp, () => {}, undefined, { cacheContent: true }),
    /Synthetic stop/,
  );
  a.deepEqual(
    visits,
    refs.slice(0, 2).map((c) => c.id),
  );
  await rm(join(root, 'inspection', `${refs[0]!.id}.json`));
  fail = false;
  await inspectOrder(scanner, root, m, cp, () => {}, undefined, { cacheContent: true });
  a.deepEqual(
    visits,
    refs.map((c) => c.id),
  );
});
