import type { Evidence, Manifest, OrderReview } from './models.js';
import { assert } from '../../shared/errors.js';
import { hash } from '../../shared/hash.js';
import { audit, reviewTemplate } from './order.js';
export function evidenceDigest(e: Omit<Evidence, 'digest'> | Evidence) {
  const { digest, ...value } = e as Evidence;
  return hash(JSON.stringify(value));
}
const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
export function inspectionIds(m: Manifest) {
  // Visit every entry in reading order. Sampling first caused visible jumps.
  return audit(m).candidate;
}
export function resolveFromEvidence(m: Manifest, evidence: Evidence[]): OrderReview {
  const { candidate } = audit(m),
    map = new Map(evidence.map((e) => [e.chapterId, e]));
  for (const e of evidence) {
    assert(
      e.inventoryFingerprint === m.inventoryFingerprint && e.digest === evidenceDigest(e),
      'Bukti inspeksi basi/rusak.',
      3,
    );
    const ref = m.chapters.find((c) => c.id === e.chapterId);
    assert(
      ref && e.url === ref.url && e.canonicalUrl === ref.url,
      'Identitas bukti tidak cocok.',
      3,
    );
  }
  const proof = (id: string) => {
    const i = candidate.findIndex((c) => c.id === id),
      e = map.get(id);
    if (!e) return null;
    const previous = candidate[i - 1],
      next = candidate[i + 1];
    // Require both expected boundaries where present, not merely absent navigation.
    const left = !previous ? !e.prev : e.prev === previous.url;
    const right = !next ? !e.next : e.next === next.url;
    if (!left || !right) return null;
    return e;
  };
  const review = reviewTemplate(m, candidate);
  review.headingAliases = [];
  for (const resolution of review.conflictResolutions) {
    const issue = m.issues.find((i) => i.id === resolution.issueId)!;
    assert(
      !['orientation', 'unknown', 'navigation', 'duplicate_content'].includes(issue.type),
      'Konflik membutuhkan review tambahan di luar bukti label.',
      3,
    );
    const proofs = issue.ids.map(proof);
    assert(
      proofs.length > 0 && proofs.every(Boolean),
      `Navigasi belum membuktikan konflik ${issue.type} (${issue.id.slice(0, 12)}).`,
      3,
    );
    resolution.disposition = issue.type === 'gap' ? 'numbering_only' : 'verified_order';
    resolution.evidence = `Inventory ${m.inventoryFingerprint}; urutan sumber dan canonical cocok; next/prev menghubungkan tetangga inventory. Bukti: ${proofs.map((e) => e!.digest).join(', ')}. ${issue.type === 'gap' ? 'Diskontinuitas label; tidak ada URL tambahan pada tautan batas yang diperiksa. Klaim hanya mencakup inventory tersedia, bukan kelengkapan karya.' : 'Semua URL berbeda tetap disertakan; nomor label tidak dipakai sebagai identitas.'}`;
  }
  for (const e of evidence) {
    const c = m.chapters.find((c) => c.id === e.chapterId)!;
    if (normalize(c.rawLabel) !== e.heading)
      review.headingAliases.push({ id: c.id, heading: e.heading, evidenceDigest: e.digest });
  }
  return review;
}
