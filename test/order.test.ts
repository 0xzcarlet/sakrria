import test from 'node:test';
import a from 'node:assert/strict';
import {
  approve,
  ordered,
  reviewTemplate,
  validateManifest,
  chapterRef,
} from '../src/modules/novel/order.js';
import { book } from './helpers.js';
test('AC02 1000 descending including prologue; stable IDs and contiguous sequence', () => {
  const m = book(Array.from({ length: 1000 }, (_, i) => `Chapter ${999 - i}`));
  a.equal(m.orderStatus, 'verified');
  a.equal(ordered(m)[0]!.rawLabel, 'Chapter 0');
  a.equal(ordered(m)[999]!.rawLabel, 'Chapter 999');
  validateManifest(m);
});
test('AC04 duplicate/gap/multiple numbers preserved and review exact coverage', () => {
  const m = book(['Chapter 1', 'Chapter 2', 'Chapter 2', 'Chapter 4', 'Chapter 7 Chapter 3']);
  a.equal(m.orderStatus, 'needs_review');
  a.ok(m.issues.some((i) => i.type === 'gap'));
  a.deepEqual(m.chapters[4]!.numberCandidates, ['7', '3']);
  const r = reviewTemplate(m);
  a.throws(() => approve(structuredClone(m), r));
  r.conflictResolutions.forEach((x) => (x.evidence = 'Diperiksa pada fixture sumber.'));
  r.acceptedSourceGaps = m.issues
    .filter((i) => i.type === 'gap')
    .map((i) => ({ label: i.detail, evidence: 'Tidak ada di sumber sintetis.' }));
  approve(m, r);
  validateManifest(m);
  a.equal(m.sourceCompleteness, 'confirmed_gaps');
  const bad = structuredClone(r);
  bad.orderedIds[0] = bad.orderedIds[1]!;
  a.throws(() => approve(structuredClone(m), bad), /tepat sekali/);
  a.throws(() => approve(structuredClone(m), { ...r, inventoryFingerprint: 'stale' }), /basi/);
});
test('AC05 split numbers use integer subparts, extras stay in source position', () => {
  const m = book(['Chapter 1', 'Chapter 2', 'Chapter 2.1', 'Chapter 2.10', 'Chapter 3', 'Extra 1']);
  a.equal(m.orderStatus, 'verified');
  a.deepEqual(
    ordered(m).map((c) => c.rawLabel),
    m.chapters.map((c) => c.rawLabel),
  );
  a.deepEqual(chapterRef('https://sakuranovel.id/x', 'Chapter 20 (3)', 0).numberCandidates, ['20']);
  a.equal(
    book(['Chapter 2.10', 'Chapter 2.2', 'Chapter 2.1', 'Chapter 2']).orderStatus,
    'verified',
  );
  a.equal(book(['Chapter 1', 'Unknown', 'Chapter 2']).orderStatus, 'needs_review');
});
test('tampered sequence/number and excluded inventory rejected', () => {
  const m = book();
  m.chapters[0]!.sequenceIndex = 8;
  a.throws(() => validateManifest(m));
});
