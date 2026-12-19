import type { Pool, PoolClient } from 'pg';
import type { StoredAsset } from '../models.js';
import { validateAsset } from '../validation.js';
import { assert } from '../../../shared/errors.js';
import { transaction } from './database.js';
export async function savePublication(client: PoolClient, asset: StoredAsset) {
  if (!asset.publication) return;
  validateAsset(asset);
  const p = asset.publication;
  assert(
    p.provider === 'r2' &&
      p.bucket.length <= 63 &&
      p.object_key.length <= 1024 &&
      p.public_url.length <= 2048 &&
      /^https:\/\//.test(p.public_url),
    'Referensi publik aset tidak valid.',
    3,
  );
  await client.query(
    'INSERT INTO asset_publications(asset_id,provider,bucket,object_key,public_url) VALUES($1,$2,$3,$4,$5) ON CONFLICT(asset_id) DO UPDATE SET provider=EXCLUDED.provider,bucket=EXCLUDED.bucket,object_key=EXCLUDED.object_key,public_url=EXCLUDED.public_url,uploaded_at=CASE WHEN (asset_publications.provider,asset_publications.bucket,asset_publications.object_key,asset_publications.public_url) IS DISTINCT FROM (EXCLUDED.provider,EXCLUDED.bucket,EXCLUDED.object_key,EXCLUDED.public_url) THEN clock_timestamp() ELSE asset_publications.uploaded_at END',
    [asset.id, p.provider, p.bucket, p.object_key, p.public_url],
  );
}
export class AssetPublicationsRepository {
  constructor(private readonly pool: Pool) {}
  async covers(after = '', limit = 100): Promise<StoredAsset[]> {
    const rows = (
      await this.pool.query(
        'SELECT a.* FROM assets a WHERE a.id>$1 AND EXISTS(SELECT 1 FROM novels n WHERE n.cover_asset_id=a.id) ORDER BY a.id LIMIT $2',
        [after, limit],
      )
    ).rows;
    return rows.map((row) => ({ ...row, byte_size: Number(row.byte_size) }));
  }
  async save(asset: StoredAsset) {
    await transaction(this.pool, (c) => savePublication(c, asset));
  }
}
