import type { CatalogAssetStore } from './ports.js';
import type { StoredAsset } from './models.js';
import type { WebpAssets } from './webp-assets.js';
import type { R2Publisher } from '../storage/r2/publisher.js';
/** Keep the shared WebP pipeline and a verified local backup; publish only covers. */
export class R2Assets implements CatalogAssetStore {
  constructor(
    private readonly local: WebpAssets,
    private readonly publisher: R2Publisher,
    private readonly signal?: AbortSignal,
  ) {}
  async put(url: string) {
    return this.prepare(await this.local.put(url));
  }
  async verify(asset: StoredAsset) {
    return (await this.local.verify(asset)) || this.publisher.verify(asset, this.signal);
  }
  prepare(asset: StoredAsset) {
    return this.publisher.prepare(asset, () => this.local.read(asset), this.signal);
  }
}
