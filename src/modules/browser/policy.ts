import { assert } from '../../shared/errors.js';
import { sourceUrl } from '../sources/sakuranovel/url.js';

export interface BrowserPolicy {
  minDelayMs: number;
  assets: { allowed: boolean; hosts: string[] };
}

// Runtime bounds only. No permission records, legal assertions, or approval files.
export function browserPolicy(url: string, extraAssetHosts: string[] = []): BrowserPolicy {
  const host = new URL(sourceUrl(url, true)).hostname;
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
      hosts: [...new Set([host, ...extraAssetHosts.map((h) => h.toLowerCase())])],
    },
  };
}
