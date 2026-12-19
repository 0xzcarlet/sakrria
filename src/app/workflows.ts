import type { Manifest, OrderReview } from '../modules/novel/models.js';
import type { Source, InspectionSource } from '../modules/sources/ports.js';
import type { Log } from '../shared/logging.js';
import type { ExportOptions } from '../modules/epub/ports.js';
import type { JobCheckpoint } from '../modules/jobs/ports.js';
import { CheckpointService } from '../modules/jobs/checkpoint.service.js';
import { FileJobRepository } from '../modules/storage/filesystem/job.repository.js';
import { createFileServices } from './composition.js';
/** Convenience API for local CLI/scripts. Reusable services are exposed by createJobServices. */
export class Checkpoint extends CheckpointService {
  constructor(readonly root: string) {
    super(new FileJobRepository(root));
  }
}
export const saveManifest = (root: string, m: Manifest) =>
  createFileServices(root).manifests.save(m);
export const requireOrder = (root: string, m: Manifest, checkpoint: JobCheckpoint) =>
  createFileServices(root).manifests.requireOrder(m, checkpoint);
export const prepare = (
  source: Source,
  root: string,
  options: { refresh?: boolean; review?: OrderReview },
  checkpoint: JobCheckpoint,
) => createFileServices(root).manifests.prepare(source, options, checkpoint);
export const cachedChapters = (root: string, m: Manifest) =>
  createFileServices(root).collection.cachedChapters(m);
export const offlineBuild = (
  root: string,
  m: Manifest,
  checkpoint: JobCheckpoint,
  log: Log,
  options: ExportOptions,
) => createFileServices(root).exporter.build(m, checkpoint, log, options);
export async function collect(
  source: Source,
  root: string,
  m: Manifest,
  checkpoint: JobCheckpoint,
  log: Log,
  options: ExportOptions & { signal?: AbortSignal },
) {
  const services = createFileServices(root);
  await services.collection.collect(source, m, checkpoint, log, options);
  return services.exporter.build(m, checkpoint, log, options);
}
export const status = (root: string) => createFileServices(root).status.get();
export const inspectOrder = (
  source: InspectionSource,
  root: string,
  m: Manifest,
  checkpoint: JobCheckpoint,
  log: Log,
  signal?: AbortSignal,
  options: { cacheContent?: boolean } = {},
) => createFileServices(root).inspection.run(source, m, checkpoint, log, signal, options);
