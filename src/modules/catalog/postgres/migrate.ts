import type { Pool } from 'pg';
import { readFile, readdir } from 'node:fs/promises';
import { transaction } from './database.js';
import { assert } from '../../../shared/errors.js';
import { hash } from '../../../shared/hash.js';
export async function migrate(pool: Pool) {
  const folder = new URL('../migrations/', import.meta.url);
  const files = (await readdir(folder)).filter((f) => /^\d+_[a-z0-9_]+\.sql$/.test(f)).sort();
  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(1935763041,1)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS catalog_migrations(version varchar(100) PRIMARY KEY, digest varchar(64) NOT NULL, applied_at timestamptz(3) NOT NULL DEFAULT now())',
    );
    for (const file of files) {
      const sql = await readFile(new URL(file, folder), 'utf8');
      const digest = hash(sql);
      const existing = await client.query(
        'SELECT digest FROM catalog_migrations WHERE version=$1',
        [file],
      );
      if (existing.rowCount) {
        assert(
          existing.rows[0].digest === digest,
          'Migrasi terpasang telah berubah; buat migrasi baru.',
          2,
        );
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO catalog_migrations(version,digest) VALUES($1,$2)', [
        file,
        digest,
      ]);
    }
  });
}
export async function requireSchema(pool: Pool) {
  const result = await pool.query("SELECT to_regclass('catalog_migrations') AS table_name");
  assert(result.rows[0]?.table_name, 'Schema katalog belum dibuat. Jalankan db:migrate.');
  const applied = await pool.query('SELECT version FROM catalog_migrations WHERE version=$1', [
    '005_terminal_chapter_failures.sql',
  ]);
  assert(applied.rowCount, 'Schema katalog belum lengkap. Jalankan db:migrate.');
}
