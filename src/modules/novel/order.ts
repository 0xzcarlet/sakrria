import type { ChapterRef, Issue, Manifest, OrderReview } from './models.js';
import { assert } from '../../shared/errors.js';
import { canonical } from '../../shared/urls.js';
import { hash } from '../../shared/hash.js';
export function chapterRef(
  url: string,
  label: string,
  rawIndex: number,
  id = hash(canonical(url)),
): ChapterRef {
  const numberCandidates = [
    ...label.matchAll(/\b(?:chapter|bab|ch\.?)[\s:#-]*(\d+(?:\.\d+)*)/gi),
  ].map((m) => m[1]!);
  if (!numberCandidates.length && /^\s*\d+(?:\.\d+)*\s*$/.test(label))
    numberCandidates.push(label.trim());
  const kind = /side\s*story/i.test(label)
    ? 'side_story'
    : /extra|omake|bonus/i.test(label)
      ? 'extra'
      : /prolog/i.test(label) || numberCandidates[0] === '0'
        ? 'prologue'
        : numberCandidates.length
          ? 'main'
          : 'unknown';
  return {
    id,
    url: canonical(url),
    rawLabel: label,
    rawIndex,
    numberCandidates,
    kind,
    sequenceIndex: null,
  };
}
export const inventoryHash = (
  m: Pick<
    Manifest,
    'sourceUrl' | 'title' | 'author' | 'language' | 'chapters' | 'cover' | 'sourceStatus'
  >,
) =>
  hash(
    JSON.stringify([
      m.sourceUrl,
      m.title,
      m.author,
      m.language,
      m.cover ?? null,
      m.sourceStatus ?? null,
      m.chapters.map((c) => [
        c.id,
        c.url,
        c.rawLabel,
        c.rawIndex,
        c.kind,
        c.numberCandidates,
        c.sourceRevision ?? null,
      ]),
    ]),
  );
export const orderHash = (m: Manifest) =>
  hash(JSON.stringify([ordered(m).map((c) => c.id), m.excluded, m.review]));
export const ordered = (m: Manifest) =>
  m.chapters
    .filter((c) => c.sequenceIndex !== null)
    .sort((a, b) => a.sequenceIndex! - b.sequenceIndex!);
function compare(a: string, b: string) {
  const x = a.split('.').map(BigInt),
    y = b.split('.').map(BigInt);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (i >= x.length) return -1;
    if (i >= y.length) return 1;
    if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
  }
  return 0;
}
export function issue(type: string, ids: string[], detail: string): Issue {
  return { id: hash(JSON.stringify([type, ids, detail])), type, ids, detail };
}
export const AUDIT_VERSION = 2;
export const auditFingerprint = (m: Manifest) =>
  hash(
    JSON.stringify([
      AUDIT_VERSION,
      m.inventoryFingerprint,
      m.issues.map((i) => [i.id, i.type, i.ids, i.detail]),
    ]),
  );
export function audit(m: Manifest): { candidate: ChapterRef[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const add = (type: string, ids: string[], detail: string) =>
    issues.push(issue(type, ids, detail));
  const simple = m.chapters.filter(
    (c) => ['main', 'prologue'].includes(c.kind) && c.numberCandidates.length === 1,
  );
  const signs = simple
    .slice(1)
    .map((c, i) => Math.sign(compare(c.numberCandidates[0]!, simple[i]!.numberCandidates[0]!)))
    .filter(Boolean);
  const descending = signs.length > 0 && signs.every((s) => s < 0);
  const candidate = descending ? [...m.chapters].reverse() : [...m.chapters];
  if (signs.some((s) => s < 0) && signs.some((s) => s > 0))
    add(
      'orientation',
      simple.map((c) => c.id),
      'Orientasi numerik tidak konsisten; urutan sumber dipertahankan sebagai kandidat.',
    );
  const numbers = new Map<string, string[]>();
  const labels = new Map<string, string[]>();
  for (const c of m.chapters) {
    if (c.kind === 'unknown') add('unknown', [c.id], 'Label tidak dikenal.');
    if (c.numberCandidates.length > 1)
      add('multi_number', [c.id], 'Lebih dari satu nomor chapter.');
    if (['main', 'prologue', 'side_story'].includes(c.kind)) {
      // This is candidate coverage, not selection of a primary chapter number.
      for (const value of new Set(c.numberCandidates)) {
        const n = value
          .split('.')
          .map((x) => BigInt(x).toString())
          .join('.');
        numbers.set(n, [...(numbers.get(n) ?? []), c.id]);
      }
    }
    labels.set(c.rawLabel, [...(labels.get(c.rawLabel) ?? []), c.id]);
  }
  for (const [n, ids] of numbers)
    if (ids.length > 1) add('duplicate_number', ids, `Nomor ${n} dipakai URL berbeda.`);
  for (const [label, ids] of labels)
    if (ids.length > 1) add('duplicate_label', ids, `Label identik: ${label}`);
  const ints = [...new Set([...numbers.keys()].map((n) => n.split('.')[0]!))]
    .map(BigInt)
    .sort((a, b) => (a < b ? -1 : 1));
  for (let i = 1; i < ints.length; i++)
    if (ints[i]! - ints[i - 1]! > 1n) {
      const boundaries = m.chapters
        .filter((c) =>
          c.numberCandidates.some(
            (n) => BigInt(n.split('.')[0]!) === ints[i - 1] || BigInt(n.split('.')[0]!) === ints[i],
          ),
        )
        .map((c) => c.id);
      add('gap', boundaries, `${ints[i - 1]! + 1n}..${ints[i]! - 1n}`);
    }
  return { candidate, issues };
}
export function reviewTemplate(m: Manifest, candidate = audit(m).candidate): OrderReview {
  return {
    version: 2,
    auditFingerprint: auditFingerprint(m),
    inventoryFingerprint: m.inventoryFingerprint,
    orderedIds: candidate.map((c) => c.id),
    exclusions: [],
    acceptedSourceGaps: [],
    conflictResolutions: m.issues.map((i) => ({ issueId: i.id, evidence: '' })),
  };
}
export function approve(m: Manifest, review?: OrderReview): Manifest {
  const { candidate, issues } = audit(m);
  m.issues = [
    ...issues,
    ...m.issues.filter(
      (i) =>
        ['duplicate_content', 'navigation'].includes(i.type) && !issues.some((x) => x.id === i.id),
    ),
  ];
  m.chapters.forEach((c) => (c.sequenceIndex = null));
  m.excluded = [];
  m.review = null;
  m.orderFingerprint = null;
  m.orderStatus = 'needs_review';
  if (!review && m.issues.length) return m;
  let ids = candidate.map((c) => c.id);
  if (review) {
    assert(
      review.version === 2 &&
        review.inventoryFingerprint === m.inventoryFingerprint &&
        review.auditFingerprint === auditFingerprint(m),
      'Review basi atau schema tidak valid.',
    );
    assert(
      Array.isArray(review.orderedIds) &&
        review.orderedIds.length > 0 &&
        Array.isArray(review.exclusions) &&
        Array.isArray(review.acceptedSourceGaps) &&
        Array.isArray(review.conflictResolutions),
      'Schema review tidak valid.',
    );
    const all = [...review.orderedIds, ...review.exclusions.map((x) => x.id)];
    assert(
      all.length === m.chapters.length &&
        new Set(all).size === all.length &&
        all.every((id) => m.chapters.some((c) => c.id === id)),
      'Setiap ID wajib tepat sekali pada orderedIds/exclusions.',
    );
    assert(
      review.exclusions.every((x) => typeof x.reason === 'string' && x.reason.trim()),
      'Alasan exclusion wajib.',
    );
    assert(
      review.conflictResolutions.every(
        (x) =>
          m.issues.some((i) => i.id === x.issueId) &&
          typeof x.evidence === 'string' &&
          x.evidence.trim(),
      ) &&
        new Set(review.conflictResolutions.map((x) => x.issueId)).size ===
          review.conflictResolutions.length,
      'Resolusi konflik tidak valid.',
    );
    assert(
      m.issues.every((i) => review.conflictResolutions.some((r) => r.issueId === i.id)),
      'Semua konflik wajib memiliki bukti resolusi.',
    );
    assert(
      review.acceptedSourceGaps.every(
        (g) =>
          typeof g.label === 'string' &&
          g.label.trim() &&
          typeof g.evidence === 'string' &&
          g.evidence.trim(),
      ),
      'Bukti gap sumber wajib.',
    );
    assert(
      m.issues
        .filter((i) => i.type === 'gap')
        .every(
          (i) =>
            review.acceptedSourceGaps.some((g) => g.label === i.detail) ||
            review.conflictResolutions.some(
              (r) => r.issueId === i.id && r.disposition === 'numbering_only',
            ),
        ),
      'Gap harus dikonfirmasi sebagai gap sumber atau diselesaikan sebagai penomoran dengan bukti.',
    );
    if (review.headingAliases)
      assert(
        Array.isArray(review.headingAliases) &&
          new Set(review.headingAliases.map((a) => a.id)).size === review.headingAliases.length &&
          review.headingAliases.every(
            (a) =>
              m.chapters.some((c) => c.id === a.id) &&
              typeof a.heading === 'string' &&
              a.heading.trim() &&
              /^[a-f0-9]{64}$/.test(a.evidenceDigest),
          ),
        'Alias heading tidak valid.',
      );
    ids = review.orderedIds;
    m.excluded = review.exclusions;
    m.review = review;
  }
  ids.forEach((id, i) => {
    m.chapters.find((c) => c.id === id)!.sequenceIndex = i;
  });
  m.sourceCompleteness = m.review?.acceptedSourceGaps.length
    ? 'confirmed_gaps'
    : 'verified_available_inventory';
  m.orderStatus = 'verified';
  m.orderFingerprint = orderHash(m);
  return m;
}
export function validateManifest(m: Manifest) {
  assert(
    m.seriesId === hash(m.sourceUrl) &&
      Number.isFinite(Date.parse(m.discoveredAt)) &&
      (m.author === null || typeof m.author === 'string'),
    'Identitas/metadata manifest tidak valid.',
  );
  assert(
    m.schemaVersion === 1 &&
      typeof m.title === 'string' &&
      m.title.trim() &&
      /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(m.language),
    'Schema manifest/metadata tidak valid.',
  );
  assert(
    Array.isArray(m.chapters) &&
      m.chapters.length > 0 &&
      new Set(m.chapters.map((c) => c.id)).size === m.chapters.length,
    'Inventory kosong atau ID ganda.',
  );
  assert(
    m.chapters.every(
      (c) =>
        /^[A-Za-z0-9_-]{1,128}$/.test(c.id) &&
        typeof c.rawLabel === 'string' &&
        c.rawLabel.trim() &&
        Array.isArray(c.numberCandidates),
    ),
    'Chapter schema tidak valid.',
  );
  assert(inventoryHash(m) === m.inventoryFingerprint, 'Fingerprint inventory tidak cocok.');
  const copy = structuredClone(m);
  copy.issues = []; // Recompute structural audit, retain post-collection conflicts.
  copy.issues = m.issues.filter((i) => ['duplicate_content', 'navigation'].includes(i.type));
  approve(copy, m.review ?? undefined);
  assert(
    m.orderStatus === 'verified' &&
      copy.orderStatus === 'verified' &&
      orderHash(m) === m.orderFingerprint &&
      copy.orderFingerprint === m.orderFingerprint &&
      copy.sourceCompleteness === m.sourceCompleteness,
    'Manifest order belum valid.',
    3,
  );
  assert(
    ordered(m).every((c, i) => c.sequenceIndex === i),
    'Sequence tidak kontinu.',
    3,
  );
}
export function manifest(
  meta: {
    sourceUrl: string;
    title: string;
    author?: string | null;
    language?: string;
    cover?: string;
  },
  chapters: ChapterRef[],
): Manifest {
  const m: Manifest = {
    schemaVersion: 1,
    seriesId: hash(meta.sourceUrl),
    sourceUrl: meta.sourceUrl,
    title: meta.title,
    author: meta.author ?? null,
    language: meta.language ?? 'id',
    discoveredAt: new Date().toISOString(),
    inventoryFingerprint: '',
    orderFingerprint: null,
    orderStatus: 'needs_review',
    sourceCompleteness: 'verified_available_inventory',
    chapters,
    excluded: [],
    issues: [],
    review: null,
    ...(meta.cover ? { cover: meta.cover } : {}),
  };
  m.inventoryFingerprint = inventoryHash(m);
  return approve(m);
}
