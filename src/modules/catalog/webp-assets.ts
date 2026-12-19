import sharp from 'sharp';
import { mkdir, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assert } from '../../shared/errors.js';
import { hash } from '../../shared/hash.js';
import type { CatalogAssetStore } from './ports.js';
import type { StoredAsset } from './models.js';
import { validateAsset } from './validation.js';
export class WebpAssets implements CatalogAssetStore {
  private cache = new Map<string, Promise<StoredAsset>>();
  constructor(
    private readonly root: string,
    private readonly load: (url: string) => Promise<Uint8Array>,
  ) {}
  async put(url: string) {
    let pending = this.cache.get(url);
    if (pending && !(await this.verify(await pending))) {
      this.cache.delete(url);
      pending = undefined;
    }
    if (!pending) {
      pending = this.convert(url);
      this.cache.set(url, pending);
      pending.catch(() => this.cache.delete(url));
    }
    return pending;
  }
  async read(asset: StoredAsset): Promise<Uint8Array> {
    validateAsset(asset);
    const bytes = await readFile(join(this.root, asset.storage_key));
    assert(
      bytes.length === asset.byte_size && hash(bytes) === asset.id,
      'File cover lokal tidak sesuai hash/ukuran.',
      3,
    );
    return bytes;
  }
  async verify(asset: StoredAsset) {
    try {
      await this.read(asset);
      return true;
    } catch {
      return false;
    }
  }
  private async convert(url: string): Promise<StoredAsset> {
    const input = await this.load(url);
    assert(
      input.length > 0 && input.length <= 20 * 1024 * 1024,
      'Ukuran gambar katalog tidak valid.',
      5,
    );
    const image = sharp(input, { limitInputPixels: 40_000_000, animated: true });
    const meta = await image.metadata();
    assert(
      ['jpeg', 'png', 'webp', 'gif', 'avif'].includes(meta.format ?? ''),
      'Format gambar katalog tidak didukung.',
      5,
    );
    const bytes = await image.rotate().webp({ lossless: true }).toBuffer();
    const output = await sharp(bytes, { animated: true }).metadata();
    assert(output.width && output.height && output.format === 'webp', 'Konversi WebP gagal.', 5);
    const id = hash(bytes),
      storage_key = `assets/${id}.webp`;
    await mkdir(join(this.root, 'assets'), { recursive: true, mode: 0o700 });
    const temp = join(this.root, `${storage_key}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temp, join(this.root, storage_key));
    } finally {
      await rm(temp, { force: true });
    }
    return {
      id,
      storage_key,
      mime_type: 'image/webp',
      byte_size: bytes.length,
      width: output.width,
      height: output.pageHeight ?? output.height,
    };
  }
}
