import type { Manifest, ChapterCache, ChapterRef, Issue } from '../novel/models.js';
import type { Log } from '../../shared/logging.js';
import { AppError, assert } from '../../shared/errors.js';
import type { Source } from '../sources/ports.js';
import type { ContentAssets, ContentAssetsFactory } from '../content/ports.js';
import { sanitize, contentHash } from '../content/sanitizer.js';
import type { JobRepository } from '../storage/ports.js';
import type { JobCheckpoint } from '../jobs/ports.js';
import { ManifestService } from './manifest.service.js';
import { approve, ordered, validateManifest } from '../novel/order.js';
import { collectionIssues, navigationIssues } from '../novel/integrity.js';

export class CollectionService {
  constructor(
    private readonly repository: JobRepository,
    private readonly manifests: ManifestService,
    private readonly assets: ContentAssetsFactory,
  ) {}
  async obtainChapter(
    source: Source,
    m: Manifest,
    ref: ChapterRef,
    manager: ContentAssets,
    signal?: AbortSignal,
  ): Promise<ChapterCache> {
    if (signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
    const previous = await this.repository.getChapter(m, ref);
    if (previous) return previous;
    const raw = await source.chapter(ref),
      normalized = await sanitize(raw.html, ref.url, manager);
    const cached: ChapterCache = {
      schemaVersion: 1,
      chapterId: ref.id,
      sourceUrl: ref.url,
      inventoryFingerprint: m.inventoryFingerprint,
      snapshotAt: m.discoveredAt,
      contentHash: contentHash(normalized.content, normalized.assets),
      fetchedAt: new Date().toISOString(),
      status: 'complete',
      ...normalized,
      ...(raw.next ? { next: raw.next } : {}),
      ...(raw.prev ? { prev: raw.prev } : {}),
      ...(raw.sourceRevision ? { sourceRevision: raw.sourceRevision } : {}),
    };
    if (signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
    await this.repository.putChapter(cached);
    return cached;
  }
  private async enforceNewIssues(m: Manifest, found: Issue[], checkpoint: JobCheckpoint) {
    const unresolved = found.filter(
      (i) => !m.review?.conflictResolutions.some((r) => r.issueId === i.id),
    );
    if (!unresolved.length) return;
    for (const i of unresolved) if (!m.issues.some((x) => x.id === i.id)) m.issues.push(i);
    // Do not silently invalidate existing decisions: save the old review separately.
    if (m.review) await this.repository.writeDocument('order-review.previous', m.review);
    m.review = null;
    approve(m);
    await this.manifests.save(m);
    await this.manifests.requireOrder(m, checkpoint);
  }
  async verify(m: Manifest, caches: ChapterCache[], checkpoint: JobCheckpoint) {
    const found = collectionIssues(m, caches);
    let changed = false;
    for (const i of found)
      if (!m.issues.some((x) => x.id === i.id)) {
        m.issues.push(i);
        changed = true;
      }
    if (changed) m.review = null;
    approve(m, m.review ?? undefined);
    await this.manifests.save(m);
    await this.manifests.requireOrder(m, checkpoint);
    validateManifest(m);
  }
  async cachedChapters(m: Manifest) {
    validateManifest(m);
    const caches: ChapterCache[] = [];
    for (const c of ordered(m)) {
      const cache = await this.repository.getChapter(m, c);
      assert(
        cache,
        `Cache tidak valid/hilang untuk ID ${c.id}. Jalankan run/import untuk melanjutkan.`,
        5,
      );
      caches.push(cache);
    }
    return caches;
  }
  async collect(
    source: Source,
    m: Manifest,
    checkpoint: JobCheckpoint,
    log: Log,
    options: { signal?: AbortSignal },
  ) {
    await this.manifests.requireOrder(m, checkpoint);
    validateManifest(m);
    const manager = this.assets((url) => source.asset(url));
    await checkpoint.set('COLLECTING');
    const refs = ordered(m);
    checkpoint.count = 0;
    for (const ref of refs) {
      if (options.signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
      let cached: ChapterCache;
      try {
        cached = await this.obtainChapter(source, m, ref, manager, options.signal);
      } catch (e) {
        await checkpoint.set(
          e instanceof AppError && e.exitCode === 4
            ? 'BLOCKED'
            : e instanceof AppError && e.exitCode === 130
              ? 'PAUSED'
              : 'FAILED',
          { failedIds: [ref.id] },
        );
        throw e;
      }
      await this.enforceNewIssues(m, navigationIssues(m, cached), checkpoint);
      checkpoint.count++;
      await checkpoint.set('COLLECTING');
      log(`[PROGRESS] ${checkpoint.count}/${refs.length} verified | sequence ${checkpoint.count}`);
    }
    // A new snapshot must not be silently mixed into a run already in progress.
    await checkpoint.set('VALIDATING');
    const latest = await source.discover();
    assert(
      latest.inventoryFingerprint === m.inventoryFingerprint,
      'Inventory berubah selama snapshot. Jalankan --refresh; output tidak diterbitkan.',
      3,
    );
    if (m.cover) {
      try {
        await this.repository.writeDocument('cover', {
          snapshotAt: m.discoveredAt,
          asset: await manager.add(m.cover),
        });
      } catch {
        log('[WARNING] Cover dihilangkan: tidak berizin/tidak tersedia/invalid.');
      }
    }
  }
}
