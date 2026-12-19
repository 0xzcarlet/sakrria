import type { Manifest, OrderReview } from '../novel/models.js';
import type { Source } from '../sources/ports.js';
import type { JobRepository } from '../storage/ports.js';
import type { JobCheckpoint } from '../jobs/ports.js';
import { AppError, assert } from '../../shared/errors.js';
import { approve, inventoryHash, ordered, reviewTemplate } from '../novel/order.js';

export class ManifestService {
  constructor(private readonly repository: JobRepository) {}
  async save(m: Manifest) {
    await this.repository.writeDocument('manifest', m);
    await this.repository.writeDocument('order-audit', {
      inventoryFingerprint: m.inventoryFingerprint,
      discovery: m.discovery ?? null,
      issues: m.issues,
      rawIds: m.chapters.map((c) => c.id),
      orderedIds: ordered(m).map((c) => c.id),
    });
  }
  async requireOrder(m: Manifest, checkpoint: JobCheckpoint) {
    if (m.orderStatus === 'verified') return;
    await this.repository.writeDocument('order-review', reviewTemplate(m));
    await checkpoint.set('NEEDS_REVIEW');
    throw new AppError(
      `Review diperlukan: ${m.issues.length} konflik. Edit ${this.repository.location('order-review')} dan jalankan ulang dengan --review.`,
      3,
    );
  }
  async prepare(
    source: Source,
    options: { refresh?: boolean; review?: OrderReview },
    checkpoint: JobCheckpoint,
  ) {
    let m: Manifest;
    if (!options.refresh && (await this.repository.hasDocument('manifest'))) {
      m = await this.repository.readDocument<Manifest>('manifest');
      assert(m.schemaVersion === 1, 'Manifest cache rusak; jalankan --refresh.');
      assert(
        m.inventoryFingerprint === inventoryHash(m),
        'Inventory cache rusak; jalankan --refresh.',
      );
    } else {
      await checkpoint.set('DISCOVERING');
      m = await source.discover();
    }
    await checkpoint.set('AUDITING');
    approve(m, options.review ?? m.review ?? undefined);
    await this.save(m);
    return m;
  }
}
