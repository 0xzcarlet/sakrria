import type { Asset, Manifest } from '../novel/models.js';
import type { Log } from '../../shared/logging.js';
import type { JobCheckpoint } from '../jobs/ports.js';
import type { JobRepository } from '../storage/ports.js';
import type { BookOutput, ExportOptions } from './ports.js';
import { CollectionService } from '../scraping/collection.service.js';
import { assert } from '../../shared/errors.js';
import { hash } from '../../shared/hash.js';
import { buildEpub, outputPath } from './builder.js';
export class ExportService {
  constructor(
    private readonly repository: JobRepository,
    private readonly collection: CollectionService,
    private readonly output: BookOutput,
  ) {}
  async build(m: Manifest, checkpoint: JobCheckpoint, log: Log, options: ExportOptions) {
    const caches = await this.collection.cachedChapters(m);
    await checkpoint.set('VALIDATING');
    await this.collection.verify(m, caches, checkpoint);
    const path = outputPath(m, options.output);
    assert(
      options.overwrite || !(await this.output.exists(path)),
      'File output sudah ada; gunakan --overwrite.',
    );
    let cover: Asset | undefined;
    try {
      const stored = await this.repository.readDocument<{ snapshotAt: string; asset: Asset }>(
        'cover',
      );
      assert(stored.snapshotAt === m.discoveredAt, 'Cover berbeda snapshot.');
      cover = stored.asset;
      await this.repository.readAsset(cover);
    } catch {
      cover = undefined;
    }
    await checkpoint.set('BUILDING');
    const bytes = await buildEpub(m, caches, this.repository, cover);
    if (options.epubcheck) {
      log('[EPUBCHECK] Memvalidasi kandidat sebelum publish…');
      await this.output.check(bytes, options.epubcheck, this.repository);
    }
    await this.output.publish(path, bytes, options.overwrite);
    checkpoint.count = caches.length;
    await this.repository.writeDocument('report', {
      schemaVersion: 1,
      snapshotAt: m.discoveredAt,
      inventoryFingerprint: m.inventoryFingerprint,
      orderFingerprint: m.orderFingerprint,
      sourceCompleteness: m.sourceCompleteness,
      acceptedSourceGaps: m.review?.acceptedSourceGaps ?? [],
      required: caches.length,
      valid: caches.length,
      output: path,
      websiteFreshness: 'not_claimed',
    });
    await checkpoint.set('COMPLETE', {
      snapshotAt: m.discoveredAt,
      inventoryFingerprint: m.inventoryFingerprint,
      orderFingerprint: m.orderFingerprint,
      output: path,
      outputHash: hash(bytes),
    });
    log(`[CHECK] ${caches.length} valid / ${caches.length} required; nav dan spine cocok.`);
    log(`[DONE] ${path}`);
    return path;
  }
}
