import { load } from 'cheerio';
import { join } from 'node:path';
import type { ChapterRef, Manifest, OrderReview, Log, RawChapter, ChapterCache } from './types.js';
import { AppError } from './types.js';
import { assert, atomicJson, canonical, hash, readJson } from './util.js';
import { audit, approve, auditFingerprint, reviewTemplate } from './order.js';
import { Assets } from './assets.js';
import { loadCache, saveCache } from './cache.js';
import { sanitize, contentHash } from './content.js';
import { Checkpoint, saveManifest } from './pipeline.js';
export interface Evidence {
  version: 1;
  inventoryFingerprint: string;
  chapterId: string;
  url: string;
  canonicalUrl: string;
  heading: string;
  next?: string;
  prev?: string;
  inspectedAt: string;
  paragraphs: number;
  characters: number;
  images: number;
  digest: string;
}
export function evidenceDigest(e: Omit<Evidence, 'digest'> | Evidence) {
  const { digest, ...value } = e as Evidence;
  return hash(JSON.stringify(value));
}
const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
export function parseEvidence(html: string, ref: ChapterRef, fingerprint: string): Evidence {
  const $ = load(html);
  const title = $('h2.title-chapter'),
    content = $('#chapter-content');
  assert(
    title.length === 1 && title.text().trim() && content.length === 1,
    'Heading/kontainer chapter tidak dikenal.',
  );
  assert(
    !$(
      '.page-links,.chapter-pagination,[data-truncated="true"],[data-preview="true"],.locked,.preview-only',
    ).length,
    'Preview/lock/pagination chapter belum terverifikasi.',
  );
  const text = content.text().trim();
  assert(
    text && !/^(error|not found|access denied|chapter locked|preview)\b/i.test(text),
    'Konten chapter kosong/error.',
  );
  const canonicalUrl = canonical(
    new URL($('link[rel="canonical"]').attr('href') ?? ref.url, ref.url).href,
  );
  assert(canonicalUrl === ref.url, 'Canonical chapter berbeda dari inventory.', 3);
  const nav = (rel: string) => {
    const urls = [
      ...new Set(
        $(`a[rel="${rel}"]`)
          .toArray()
          .map((a) => canonical(new URL($(a).attr('href')!, ref.url).href)),
      ),
    ];
    assert(urls.length <= 1, 'Link navigasi chapter bertentangan.', 3);
    return urls[0];
  };
  const heading = normalize(title.text());
  const e: Omit<Evidence, 'digest'> = {
    version: 1,
    inventoryFingerprint: fingerprint,
    chapterId: ref.id,
    url: ref.url,
    canonicalUrl,
    heading,
    inspectedAt: new Date().toISOString(),
    paragraphs: content.find('p').length,
    characters: text.length,
    images: content.find('img').length,
    ...(nav('next') ? { next: nav('next') } : {}),
    ...(nav('prev') ? { prev: nav('prev') } : {}),
  };
  return { ...e, digest: evidenceDigest(e) };
}
export interface InspectionSource {
  inspect(ref: ChapterRef, fingerprint: string): Promise<Evidence>;
  inspectAndRead?(
    ref: ChapterRef,
    fingerprint: string,
  ): Promise<{ evidence: Evidence; raw: RawChapter }>;
  asset?(url: string): Promise<Uint8Array>;
}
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
export async function inspectOrder(
  source: InspectionSource,
  root: string,
  m: Manifest,
  checkpoint: Checkpoint,
  log: Log,
  signal?: AbortSignal,
  options: { cacheContent?: boolean } = {},
) {
  approve(m);
  await saveManifest(root, m);
  await checkpoint.set('AUDITING');
  const refs = inspectionIds(m),
    evidence: Evidence[] = [];
  const manager = options.cacheContent
    ? new Assets(root, (url) => {
        assert(source.asset, 'Adapter aset tidak tersedia.');
        return source.asset(url);
      })
    : undefined;
  checkpoint.count = 0;
  for (const [i, ref] of refs.entries()) {
    if (signal?.aborted) throw new AppError('Inspeksi diinterupsi.', 130);
    const path = join(root, 'inspection', `${ref.id}.json`);
    let e: Evidence | undefined;
    try {
      const stored = await readJson<Evidence>(path);
      if (
        stored.inventoryFingerprint === m.inventoryFingerprint &&
        stored.chapterId === ref.id &&
        stored.url === ref.url &&
        stored.digest === evidenceDigest(stored)
      )
        e = stored;
    } catch {}
    const previous = options.cacheContent ? await loadCache(root, m, ref) : null;
    if (!e && previous?.inspectionEvidence) {
      const stored = previous.inspectionEvidence;
      if (
        stored.inventoryFingerprint === m.inventoryFingerprint &&
        stored.chapterId === ref.id &&
        stored.url === ref.url &&
        stored.canonicalUrl === ref.url &&
        stored.digest === evidenceDigest(stored)
      ) {
        e = stored;
        await atomicJson(path, e);
      }
    }
    let reused = !!e && (!options.cacheContent || !!previous);
    if (options.cacheContent && (!e || !previous)) {
      assert(source.inspectAndRead, 'Adapter tidak mendukung scan konten satu kunjungan.');
      const captured = await source.inspectAndRead(ref, m.inventoryFingerprint);
      e = captured.evidence;
      const normalized = await sanitize(captured.raw.html, ref.url, manager!);
      const cache: ChapterCache = {
        schemaVersion: 1,
        chapterId: ref.id,
        sourceUrl: ref.url,
        inventoryFingerprint: m.inventoryFingerprint,
        snapshotAt: m.discoveredAt,
        contentHash: contentHash(normalized.content, normalized.assets),
        fetchedAt: new Date().toISOString(),
        status: 'complete',
        inspectionEvidence: e,
        ...normalized,
        ...(captured.raw.next ? { next: captured.raw.next } : {}),
        ...(captured.raw.prev ? { prev: captured.raw.prev } : {}),
        ...(captured.raw.sourceRevision ? { sourceRevision: captured.raw.sourceRevision } : {}),
      };
      if (signal?.aborted) throw new AppError('Scan diinterupsi.', 130);
      await saveCache(root, cache);
      await atomicJson(path, e);
    } else if (!e) {
      e = await source.inspect(ref, m.inventoryFingerprint);
      await atomicJson(path, e);
    }
    assert(e, 'Bukti halaman tidak tersedia.');
    if (options.cacheContent) {
      checkpoint.count++;
      await checkpoint.set('AUDITING');
    }
    evidence.push(e);
    await atomicJson(join(root, 'order-evidence.json'), {
      version: 1,
      inventoryFingerprint: m.inventoryFingerprint,
      auditFingerprint: auditFingerprint(m),
      required: refs.length,
      inspected: evidence.length,
      entries: evidence,
    });
    log(
      `[${options.cacheContent ? 'SCAN' : 'INSPECT'}] ${i + 1}/${refs.length} | ${reused ? 'cache valid' : options.cacheContent ? 'content + metadata valid' : 'metadata valid'}`,
    );
  }
  let review: OrderReview;
  try {
    review = resolveFromEvidence(m, evidence);
  } catch (e) {
    await checkpoint.set('NEEDS_REVIEW');
    throw e;
  }
  approve(m, review);
  await atomicJson(join(root, 'order-review.json'), review);
  await saveManifest(root, m);
  log(`[ORDER] ${candidateCount(m)} entries; resolusi berbukti tersimpan.`);
  return m;
}
const candidateCount = (m: Manifest) => m.chapters.filter((c) => c.sequenceIndex !== null).length;
