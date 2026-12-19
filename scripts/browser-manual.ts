import { spawn } from 'node:child_process';
import { sourceUrl } from '../src/modules/sources/sakuranovel/url.js';

// Open the user's normal browser for manual access only. No automation connection,
// profile copying, fingerprint changes, cookie export, or automatic collection.
const url = sourceUrl(
  process.argv[2] ?? 'https://sakuranovel.id/series/a-regressors-tale-of-cultivation/',
  true,
);
const command =
  process.platform === 'darwin'
    ? 'open'
    : process.platform === 'win32'
      ? 'explorer.exe'
      : 'xdg-open';
const args = process.platform === 'darwin' ? ['-a', 'Google Chrome', url] : [url];
const child = spawn(command, args, { stdio: 'inherit', shell: false });
child.on('error', () => {
  console.error('[ERROR] Browser tidak dapat dibuka. Buka URL seri secara manual di Chrome.');
  process.exitCode = 1;
});
child.on('close', (code) => {
  if (code !== 0) {
    process.exitCode = code ?? 1;
    return;
  }
  console.log('[OPEN] Halaman dikirim ke browser biasa untuk akses manual.');
  console.log('[INFO] Command ini tidak menjalankan scraper atau mengambil sesi/cookies browser.');
});
