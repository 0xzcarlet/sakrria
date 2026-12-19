import type { Evidence, Manifest, ChapterCache, OrderReview } from '../novel/models.js';
import type { Log } from '../../shared/logging.js';
import { AppError, assert } from '../../shared/errors.js';
import { approve, auditFingerprint } from '../novel/order.js';
import { evidenceDigest, inspectionIds, resolveFromEvidence } from '../novel/evidence.js';
import type { InspectionSource } from '../sources/ports.js';
import type { JobRepository } from '../storage/ports.js';
import type { JobCheckpoint } from '../jobs/ports.js';
import type { ContentAssetsFactory } from '../content/ports.js';
import { sanitize, contentHash } from '../content/sanitizer.js';
import { ManifestService } from './manifest.service.js';

export class InspectionService {
  constructor(
    private readonly repository: JobRepository,
    private readonly manifests: ManifestService,
    private readonly assets: ContentAssetsFactory,
  ) {}
  async run(
    source: InspectionSource,
    m: Manifest,
    checkpoint: JobCheckpoint,
    log: Log,
    signal?: AbortSignal,
    options: { cacheContent?: boolean } = {},
  ) {
    approve(m);
    await this.manifests.save(m);
    await checkpoint.set('AUDITING');
    const refs = inspectionIds(m),
      evidence: Evidence[] = [];
    const manager = options.cacheContent
      ? this.assets((url) => {
          assert(source.asset, 'Adapter aset tidak tersedia.');
          return source.asset(url);
        })
      : undefined;
    checkpoint.count = 0;
    for (const [i, ref] of refs.entries()) {
      if (signal?.aborted) throw new AppError('Inspeksi diinterupsi.', 130);
      let e: Evidence | undefined;
      try {
        const stored = await this.repository.getEvidence(ref.id);
        if (
          stored &&
          stored.inventoryFingerprint === m.inventoryFingerprint &&
          stored.chapterId === ref.id &&
          stored.url === ref.url &&
          stored.digest === evidenceDigest(stored)
        )
          e = stored;
      } catch {}
      const previous = options.cacheContent ? await this.repository.getChapter(m, ref) : null;
      if (!e && previous?.inspectionEvidence) {
        const stored = previous.inspectionEvidence;
        if (
          stored &&
          stored.inventoryFingerprint === m.inventoryFingerprint &&
          stored.chapterId === ref.id &&
          stored.url === ref.url &&
          stored.canonicalUrl === ref.url &&
          stored.digest === evidenceDigest(stored)
        ) {
          e = stored;
          await this.repository.putEvidence(e);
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
        await this.repository.putChapter(cache);
        await this.repository.putEvidence(e);
      } else if (!e) {
        e = await source.inspect(ref, m.inventoryFingerprint);
        await this.repository.putEvidence(e);
      }
      assert(e, 'Bukti halaman tidak tersedia.');
      if (options.cacheContent) {
        checkpoint.count++;
        await checkpoint.set('AUDITING');
      }
      evidence.push(e);
      await this.repository.writeDocument('order-evidence', {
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
    await this.repository.writeDocument('order-review', review);
    await this.manifests.save(m);
    log(`[ORDER] ${candidateCount(m)} entries; resolusi berbukti tersimpan.`);
    return m;
  }
}
const candidateCount = (m: Manifest) => m.chapters.filter((c) => c.sequenceIndex !== null).length;
