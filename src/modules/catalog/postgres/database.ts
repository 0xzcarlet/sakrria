import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { loadEnvFile } from 'node:process';
import { readFile } from 'node:fs/promises';
import { assert, AppError } from '../../../shared/errors.js';
export async function databaseConfig(env: NodeJS.ProcessEnv = process.env): Promise<PoolConfig> {
  const connectionString = env.DATABASE_URL;
  assert(
    connectionString,
    'DATABASE_URL belum diatur. Salin .env.example menjadi .env lalu isi koneksi PostgreSQL.',
  );
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new AppError('DATABASE_URL tidak valid.', 2);
  }
  assert(
    ['postgres:', 'postgresql:'].includes(url.protocol),
    'DATABASE_URL harus memakai postgres:// atau postgresql://.',
  );
  const max = Number(env.PGPOOL_MAX ?? 4);
  assert(Number.isSafeInteger(max) && max >= 1, 'PGPOOL_MAX harus integer positif yang aman.');
  const tls = env.DATABASE_SSL ?? 'disable';
  assert(['disable', 'verify-full'].includes(tls), 'DATABASE_SSL harus disable atau verify-full.');
  assert(
    !['sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some((k) => url.searchParams.has(k)),
    'Gunakan DATABASE_SSL/DATABASE_SSL_CA, tanpa parameter SSL pada DATABASE_URL.',
  );
  return {
    connectionString,
    max,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    statement_timeout: 60000,
    application_name: 'sakuranovel-catalog',
    options: '-c timezone=UTC',
    ssl:
      tls === 'verify-full'
        ? {
            rejectUnauthorized: true,
            ...(env.DATABASE_SSL_CA ? { ca: await readFile(env.DATABASE_SSL_CA, 'utf8') } : {}),
          }
        : false,
  };
}
export function loadConfiguration(path = '.env') {
  try {
    loadEnvFile(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw new AppError('File konfigurasi .env tidak dapat dibaca.', 2);
  }
}
export async function connectDatabase() {
  const pool = new Pool(await databaseConfig());
  pool.on('error', () => {
    /* A failed idle client is discarded; foreground queries report sanitized errors. */
  });
  return pool;
}
export async function transaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
