import { AppError, assert } from '../../../shared/errors.js';
export interface R2Config {
  mode: 'r2';
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  prefix: string;
  publicBaseUrl: string;
}
export function assetStorageConfig(
  env: NodeJS.ProcessEnv = process.env,
): { mode: 'local' } | R2Config {
  const mode = env.CATALOG_ASSET_STORAGE ?? 'local';
  assert(mode === 'local' || mode === 'r2', 'CATALOG_ASSET_STORAGE harus local atau r2.');
  if (mode === 'local') return { mode };
  const required = (name: string) => {
    const value = env[name]?.trim();
    assert(value, `${name} wajib diisi untuk penyimpanan R2.`);
    return value;
  };
  const accountId = required('R2_ACCOUNT_ID');
  assert(/^[a-f0-9]{32}$/i.test(accountId), 'R2_ACCOUNT_ID harus 32 karakter hexadecimal.');
  const bucket = required('R2_BUCKET');
  assert(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket),
    'R2_BUCKET harus nama bucket valid (3–63 karakter).',
  );
  const prefix = env.R2_KEY_PREFIX?.trim() ?? 'covers';
  assert(
    prefix.length <= 128 && (!prefix || /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix)),
    'R2_KEY_PREFIX tidak valid.',
  );
  let publicBase: URL;
  try {
    publicBase = new URL(required('R2_PUBLIC_BASE_URL'));
  } catch {
    throw new AppError('R2_PUBLIC_BASE_URL harus URL publik HTTPS yang valid.', 2);
  }
  assert(
    publicBase.protocol === 'https:' &&
      !publicBase.username &&
      !publicBase.password &&
      !publicBase.search &&
      !publicBase.hash &&
      !publicBase.port &&
      !publicBase.hostname.endsWith('.r2.cloudflarestorage.com'),
    'R2_PUBLIC_BASE_URL harus URL publik HTTPS, bukan endpoint S3 privat.',
  );
  assert(
    publicBase.href.length + prefix.length + 71 <= 2048,
    'R2_PUBLIC_BASE_URL terlalu panjang.',
  );
  return {
    mode,
    accountId,
    accessKeyId: required('R2_ACCESS_KEY_ID'),
    secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
    bucket,
    prefix,
    publicBaseUrl: publicBase.href.replace(/\/+$/, ''),
  };
}
