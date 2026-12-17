import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, rename, rm, readFile, access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AppError, type Log } from './types.js';
export const hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
export const xml = (v: string) =>
  v
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
    );
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError('Proses diinterupsi.', 130));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new AppError('Proses diinterupsi.', 130));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
export function assert(condition: unknown, message: string, code = 2): asserts condition {
  if (!condition) throw new AppError(message, code);
}
export async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch (e: any) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}
export async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
export function canonical(input: string, base?: string) {
  const u = new URL(input, base);
  u.hash = '';
  for (const key of [...u.searchParams.keys()])
    if (/^utm_|^(fbclid|gclid)$/.test(key)) u.searchParams.delete(key);
  return u.href;
}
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
export const safeTitle = (v: string) =>
  Array.from(
    v
      .normalize('NFC')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
      .replace(/^[. ]+|[. ]+$/g, ''),
  )
    .slice(0, 100)
    .join('') || 'Novel';
export async function retry<T>(
  operation: () => Promise<T>,
  log: Log,
  wait = (ms: number) => sleep(ms),
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await operation();
    } catch (e) {
      if (!(e instanceof AppError) || !e.retryable || i >= 3) throw e;
      const ms = Math.max([5000, 15000, 45000][i]!, e.retryAfter);
      log(`[RETRY] ${i + 1}/3; tunggu ${Math.ceil(ms / 1000)} detik.`);
      await wait(ms);
    }
  }
}
export function httpError(status: number, after?: string) {
  const ms = after
    ? /^\d+$/.test(after)
      ? Number(after) * 1000
      : Date.parse(after) - Date.now()
    : 0;
  return new AppError(
    `HTTP ${status}.`,
    [401, 403, 451].includes(status) ? 4 : 1,
    status === 429 || status >= 500,
    Number.isFinite(ms) ? Math.max(0, ms) : 0,
  );
}
