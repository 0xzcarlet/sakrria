import { AppError, assert } from '../../../shared/errors.js';
import { canonical } from '../../../shared/urls.js';
export function sourceUrl(input: string, series = false): string {
  assert(!/(?:\/|%2f)(?:\.|%2e){1,2}(?:\/|%2f|[?#]|$)/i.test(input), 'Path URL tidak aman.');
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new AppError('URL tidak valid.', 2);
  }
  assert(
    u.protocol === 'https:' &&
      u.hostname === 'sakuranovel.id' &&
      !u.username &&
      !u.password &&
      !u.port,
    'URL harus HTTPS sakuranovel.id tanpa credentials/port.',
  );
  assert(!/%2f|%5c|%2e|\\/i.test(u.pathname) && !u.pathname.includes('..'), 'Path URL tidak aman.');
  if (series)
    assert(
      /^\/series\/[a-z0-9-]+\/$/.test(u.pathname) && !u.search,
      'Gunakan URL /series/<slug>/.',
    );
  return canonical(u.href);
}
