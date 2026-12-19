import { load } from 'cheerio';
import { AppError } from '../../shared/errors.js';
import { assert } from '../../shared/errors.js';
import { canonical } from '../../shared/urls.js';
import { sleep } from '../../shared/runtime.js';
export function pageState(html: string): 'denied' | 'challenge' | 'normal' {
  const $ = load(html);
  const text = $('.series-chapter,#chapter-content').length
    ? $('title,.access-denied,.error,.alert').text()
    : $('body').text();
  if (
    /automation (?:is )?(?:not allowed|prohibited|denied)|automated (?:access|requests) (?:are )?(?:prohibited|denied)|access denied|verification failed|verifikasi gagal|captcha failed/i.test(
      text,
    )
  )
    return 'denied';
  if (
    $('#challenge-running,#challenge-form,.cf-turnstile,[data-human-verification]').length ||
    /just a moment|checking your browser|verify (?:that )?you are human|verifying you are human|human verification|performing security verification/i.test(
      $('title').text() + ' ' + text,
    )
  )
    return 'challenge';
  return 'normal';
}
export interface VerificationPage {
  content(): Promise<string>;
  url(): string;
  isClosed(): boolean;
}
export async function waitForPage(
  page: VerificationPage,
  target: string,
  ready: (html: string) => boolean,
  onWait: () => Promise<void>,
  onResume: () => Promise<void>,
  wait = () => sleep(1000),
  signal?: AbortSignal,
  readinessTimeoutMs = 15000,
  now = Date.now,
) {
  let waiting = false;
  let normalSince: number | undefined;
  for (;;) {
    if (signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
    if (page.isClosed()) throw new AppError('Browser ditutup; progres tersimpan.', 130);
    const html = await page.content();
    const state = pageState(html);
    if (state === 'denied')
      throw new AppError('Sumber menolak akses/verifikasi. Progres tersimpan.', 4);
    assert(
      canonical(page.url()) === canonical(target),
      'Identitas halaman/redirect tidak sesuai target.',
      4,
    );
    if (state === 'normal') {
      if (!ready(html)) {
        normalSince ??= now();
        assert(
          now() - normalSince < readinessTimeoutMs,
          'Struktur halaman tidak dikenal atau konten belum lengkap setelah menunggu DOM.',
        );
        await wait();
        continue;
      }
      if (waiting) await onResume();
      return html;
    }
    normalSince = undefined;
    if (!waiting) {
      waiting = true;
      await onWait();
    }
    await wait();
  }
}
