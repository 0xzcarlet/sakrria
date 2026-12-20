import { AppError, assert } from '../../shared/errors.js';
import { sourceUrl } from '../sources/sakuranovel/url.js';

export interface BrowserPolicy {
  minDelayMs: number;
  assets: { allowed: boolean; hosts: string[] };
}

// Runtime bounds only. No permission records, legal assertions, or approval files.
export function browserPolicy(url: string, extraAssetHosts: string[] = []): BrowserPolicy {
  const host = new URL(sourceUrl(url)).hostname;
  assert(
    extraAssetHosts.every(
      (h) =>
        /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(h) && !/(^|\.)(localhost|local|internal)$/.test(h),
    ),
    'Hostname aset tidak valid.',
  );
  return {
    minDelayMs: 3000,
    assets: {
      allowed: true,
      hosts: [...new Set(['*', host, ...extraAssetHosts.map((h) => h.toLowerCase())])],
    },
  };
}

/** Report only the hostname; paths/query strings can contain signed credentials. */
export function validateAssetUrl(input: string, policy: BrowserPolicy): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new AppError('URL aset tidak valid.', 4);
  }
  assert(
    url.protocol === 'https:' && !url.username && !url.password && !url.port,
    'URL aset wajib HTTPS tanpa credentials atau port khusus.',
    4,
  );
  assert(policy.assets.allowed, 'Pengambilan aset belum diizinkan pada konfigurasi browser.', 4);
  assert(
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname) &&
      !/(^|\.)(localhost|local|internal)$/.test(url.hostname),
    'Host aset harus hostname HTTPS publik.',
    4,
  );
  assert(
    policy.assets.hosts.includes('*') || policy.assets.hosts.includes(url.hostname),
    `Aset belum diizinkan untuk host ${url.hostname}. Tambahkan --asset-host ${url.hostname}; pada ekstensi, berikan izin hostname yang sama melalui popup.`,
    4,
  );
  return url;
}
