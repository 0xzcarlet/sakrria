import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { acquireLock } from '../src/lock.js';
import { sourceUrl } from '../src/util.js';

// Read-only manual preflight. This never starts collection or creates an access approval.
const target = sourceUrl(
  process.argv[2] ?? 'https://sakuranovel.id/series/a-regressors-tale-of-cultivation/',
  true,
);
const root = resolve('.sakuranovel-epub/manual-preflight');
await mkdir(root, { recursive: true, mode: 0o700 });
const release = await acquireLock(join(root, 'process.lock'));
let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
const close = () => {
  void context?.close().catch(() => {});
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
try {
  context = await chromium.launchPersistentContext(join(root, 'browser'), {
    channel: 'chrome',
    headless: false,
    acceptDownloads: false,
  });
  const closed = new Promise<void>((resolve) => context!.once('close', () => resolve()));
  const page = context.pages()[0] ?? (await context.newPage());
  console.log('[OPEN] Chrome terlihat, profil terpisah. Selesaikan verifikasi manual pada situs.');
  console.log(
    '[INFO] Tidak ada reload otomatis, solver, ekspor cookies, atau pengunduhan chapter.',
  );
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {
    console.log(
      '[WAIT] Navigasi belum selesai. Silakan periksa jendela Chrome; tidak diulang otomatis.',
    );
  });
  await page.bringToFront().catch(() => {});
  console.log('[WAIT] Browser tetap terbuka sampai Anda menutupnya atau menekan Ctrl+C.');
  await closed;
} finally {
  await context?.close().catch(() => {});
  await release();
  process.removeListener('SIGINT', close);
  process.removeListener('SIGTERM', close);
}
