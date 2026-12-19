import type { Pool } from 'pg';
import { AssetPublicationsRepository } from '../modules/catalog/postgres/asset-publications.repository.js';
import { WebpAssets } from '../modules/catalog/webp-assets.js';
import type { R2Publisher } from '../modules/storage/r2/publisher.js';
import type { Log } from '../shared/logging.js';
import { AppError } from '../shared/errors.js';
export async function publishExistingCovers(
  pool: Pool,
  storage: string,
  publisher: R2Publisher,
  log: Log,
  signal: AbortSignal,
  limit?: number,
) {
  const repo = new AssetPublicationsRepository(pool);
  const local = new WebpAssets(storage, async () => {
    throw new AppError('Command upload cover tidak mengambil gambar dari situs.');
  });
  let after = '',
    processed = 0,
    missing = 0;
  for (;;) {
    if (signal.aborted)
      throw new AppError('Upload cover dihentikan; jalankan ulang untuk resume.', 130);
    const remaining = limit === undefined ? 100 : Math.min(100, limit - processed - missing);
    if (remaining <= 0) break;
    const assets = await repo.covers(after, remaining);
    if (!assets.length) break;
    for (const asset of assets) {
      if (signal.aborted)
        throw new AppError('Upload cover dihentikan; jalankan ulang untuk resume.', 130);
      after = asset.id;
      if (!(await local.verify(asset)) && !(await publisher.verify(asset, signal))) {
        missing++;
        log(`[MISSING] ${asset.id}: file lokal tidak tersedia/valid dan objek R2 belum tersedia.`);
        continue;
      }
      const prepared = await publisher.prepare(asset, () => local.read(asset), signal);
      if (signal.aborted)
        throw new AppError('Upload cover dihentikan; jalankan ulang untuk resume.', 130);
      await repo.save(prepared);
      processed++;
      log(`[R2] ${asset.id} | siap untuk backend`);
    }
  }
  return { processed, missing };
}
