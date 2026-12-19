import { AppError } from './errors.js';
import { type Log } from './logging.js';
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
