import type { JobRepository } from '../modules/storage/ports.js';
import type { ContentAssetsFactory } from '../modules/content/ports.js';
import type { BookOutput } from '../modules/epub/ports.js';
import { FileJobRepository } from '../modules/storage/filesystem/job.repository.js';
import { Assets } from '../modules/content/filesystem-assets.js';
import { FileBookOutput } from '../modules/epub/filesystem-output.js';
import { CheckpointService } from '../modules/jobs/checkpoint.service.js';
import { ManifestService } from '../modules/scraping/manifest.service.js';
import { InspectionService } from '../modules/scraping/inspection.service.js';
import { CollectionService } from '../modules/scraping/collection.service.js';
import { ExportService } from '../modules/epub/export.service.js';
import { StatusService } from '../modules/jobs/status.service.js';
export interface ServiceDependencies {
  repository: JobRepository;
  assets: ContentAssetsFactory;
  output: BookOutput;
}
/** Composition root: business services receive ports, never construct infrastructure. */
export function createJobServices(deps: ServiceDependencies) {
  const manifests = new ManifestService(deps.repository);
  const collection = new CollectionService(deps.repository, manifests, deps.assets);
  return {
    repository: deps.repository,
    checkpoint: new CheckpointService(deps.repository),
    manifests,
    collection,
    inspection: new InspectionService(deps.repository, manifests, deps.assets),
    exporter: new ExportService(deps.repository, collection, deps.output),
    status: new StatusService(deps.repository, deps.output),
  };
}
export function createFileServices(root: string) {
  return createJobServices({
    repository: new FileJobRepository(root),
    assets: (load) => new Assets(root, load),
    output: new FileBookOutput(),
  });
}
