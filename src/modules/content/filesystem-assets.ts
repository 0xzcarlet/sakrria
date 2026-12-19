import sharp from 'sharp';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Asset } from '../novel/models.js';
import { assert } from '../../shared/errors.js';
import { hash } from '../../shared/hash.js';
import type { ContentAssets } from './ports.js';
export class Assets implements ContentAssets {
  constructor(
    private root: string,
    private load: (url: string) => Promise<Uint8Array>,
  ) {}
  async add(url: string): Promise<Asset> {
    const input = await this.load(url);
    assert(input.length > 0 && input.length <= 20 * 1024 * 1024, 'Ukuran ilustrasi tidak valid.');
    let data: Uint8Array;
    try {
      const image = sharp(input, { limitInputPixels: 40_000_000, animated: false });
      const meta = await image.metadata();
      assert(
        ['jpeg', 'png', 'webp', 'gif', 'avif'].includes(meta.format ?? ''),
        'MIME ilustrasi tidak didukung.',
      );
      data = await image.png().toBuffer();
    } catch {
      throw new Error('Ilustrasi tidak valid atau tidak dapat dikonversi.');
    }
    const digest = hash(data),
      path = `assets/${digest}.png`;
    await mkdir(join(this.root, 'assets'), { recursive: true, mode: 0o700 });
    await writeFile(join(this.root, path), data, { mode: 0o600 });
    return { path, mime: 'image/png', digest };
  }
}
export async function assetBytes(root: string, asset: Asset) {
  assert(
    /^assets\/[a-f0-9]{64}\.png$/.test(asset.path) &&
      asset.mime === 'image/png' &&
      asset.path === `assets/${asset.digest}.png`,
    'Path/MIME aset tidak valid.',
    5,
  );
  const bytes = await readFile(join(root, asset.path));
  assert(hash(bytes) === asset.digest, 'Digest aset tidak cocok.', 5);
  return bytes;
}
