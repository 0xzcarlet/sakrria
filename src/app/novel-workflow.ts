import { AppError } from '../shared/errors.js';
import type { Manifest, OrderReview } from '../modules/novel/models.js';
import type { Source } from '../modules/sources/ports.js';
import { supportsInspection } from '../modules/sources/ports.js';
import { approve } from '../modules/novel/order.js';
import type { Log } from '../shared/logging.js';
import type { createJobServices } from './composition.js';

export type NovelCommand =
  'import' | 'status' | 'build' | 'inspect-order' | 'finish' | 'plan' | 'run';
export interface WorkflowOptions {
  refresh?: boolean;
  review?: OrderReview;
  output?: string;
  overwrite?: boolean;
  epubcheck?: string;
}
/** Reusable application workflow; terminal/process and infrastructure are supplied externally. */
export class NovelWorkflow {
  constructor(
    private readonly services: ReturnType<typeof createJobServices>,
    private readonly log: Log,
  ) {}
  async run(
    kind: NovelCommand,
    source: Source | undefined,
    options: WorkflowOptions,
    signal?: AbortSignal,
  ) {
    const { repository, checkpoint, manifests, inspection, collection, exporter, status } =
      this.services;
    if (kind === 'status') {
      this.log(JSON.stringify(await status.get(), null, 2));
      return;
    }
    if (kind === 'build') {
      if (!(await repository.hasDocument('manifest')))
        throw new AppError('Belum ada snapshot lokal untuk build.', 5);
      const manifest = await repository.readDocument<Manifest>('manifest');
      if (options.review) {
        approve(manifest, options.review);
        await manifests.save(manifest);
      }
      return exporter.build(manifest, checkpoint, this.log, options);
    }
    if (!source) throw new AppError('Sumber konten belum tersedia.', 2);
    const manifest = await manifests.prepare(source, options, checkpoint);
    if (kind === 'inspect-order' || (kind === 'finish' && manifest.orderStatus !== 'verified')) {
      if (!supportsInspection(source))
        throw new AppError('Sumber tidak mendukung inspeksi urutan.', 2);
      await inspection.run(source, manifest, checkpoint, this.log, signal, {
        cacheContent: kind === 'finish',
      });
      source.setReview?.(manifest.review);
      if (kind === 'inspect-order') return;
    }
    source.setReview?.(manifest.review);
    if (kind === 'plan') {
      this.log(
        `[PLAN] ${manifest.chapters.length} entries | ${manifest.issues.length} konflik audit | snapshot ${manifest.discoveredAt}`,
      );
      await manifests.requireOrder(manifest, checkpoint);
      return;
    }
    await collection.collect(source, manifest, checkpoint, this.log, { signal });
    return exporter.build(manifest, checkpoint, this.log, options);
  }
}
