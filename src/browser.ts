import { chromium, type BrowserContext, type Page } from 'playwright';
import { mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from 'cheerio';
import { AppError, type Log } from './types.js';
import { assert, canonical, exists, httpError, retry, sleep, sourceUrl } from './util.js';
import type { BrowserPolicy } from './policy.js';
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
export class VisibleBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private last = 0;
  private target = '';
  private navigationDenied = false;
  constructor(
    private home: string,
    private policy: BrowserPolicy,
    private delay: number,
    private log: Log,
    private onVerification: (waiting: boolean) => Promise<void>,
    private signal?: AbortSignal,
  ) {}
  async open() {
    const profile = join(this.home, 'browser');
    await mkdir(profile, { recursive: true, mode: 0o700 });
    await chmod(profile, 0o700);
    try {
      this.context = await chromium.launchPersistentContext(profile, {
        headless: false,
        ...((await exists(chromium.executablePath())) ? {} : { channel: 'chrome' }),
        acceptDownloads: false,
        serviceWorkers: 'block',
      });
      this.page = this.context.pages()[0] ?? (await this.context.newPage());
      // Guard every request and redirect; no third-party ads, trackers or off-domain navigation.
      await this.context.route('**/*', async (route) => {
        const req = route.request();
        let u: URL;
        try {
          u = new URL(req.url());
        } catch {
          await route.abort();
          return;
        }
        const main = req.isNavigationRequest() && req.frame() === this.page!.mainFrame();
        const challengeHost = u.hostname === 'challenges.cloudflare.com';
        const allowed =
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.port &&
          (main
            ? req.method() === 'GET' &&
              u.hostname === 'sakuranovel.id' &&
              canonical(u.href) === this.target
            : u.hostname === 'sakuranovel.id' ||
              challengeHost ||
              this.policy.assets.hosts.includes(u.hostname));
        if (!allowed) {
          if (main) this.navigationDenied = true;
          await route.abort();
        } else await route.continue();
      });
    } catch {
      throw new AppError(
        'Browser gagal dibuka. Jalankan npm run browser:install atau pasang Google Chrome yang kompatibel.',
      );
    }
  }
  async close() {
    await this.context?.close();
  }
  private async pace() {
    await sleep(
      Math.max(0, Math.max(3000, this.delay, this.policy.minDelayMs) - (Date.now() - this.last)),
      this.signal,
    );
    this.last = Date.now();
  }
  async navigate(url: string, ready: (html: string) => boolean) {
    sourceUrl(url);
    assert(this.page, 'Browser belum dibuka.');
    const page = this.page;
    return retry(
      async () => {
        if (this.signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
        await this.pace();
        let response;
        this.target = canonical(url);
        this.navigationDenied = false;
        try {
          response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        } catch (e) {
          if (this.navigationDenied) throw new AppError('Redirect/navigasi tidak diizinkan.', 4);
          if (page.isClosed() || this.signal?.aborted)
            throw new AppError('Browser ditutup/proses diinterupsi.', 130);
          throw new AppError('Navigasi gagal/timeout.', 1, true);
        }
        const html = await page.content(),
          state = pageState(html);
        if (state === 'denied') throw new AppError('Sumber menolak akses.', 4);
        if (state !== 'challenge' && response && !response.ok())
          throw httpError(response.status(), response.headers()['retry-after']);
        return waitForPage(
          page,
          url,
          ready,
          async () => {
            await this.onVerification(true);
            this.log(
              '[PAUSED] Human verification. Selesaikan manual di browser yang terlihat. Ctrl+C untuk berhenti.',
            );
          },
          async () => {
            await this.onVerification(false);
            this.log('[RESUME] Halaman target telah valid.');
          },
          () => sleep(1000, this.signal),
          this.signal,
        );
      },
      this.log,
      (ms) => sleep(ms, this.signal),
    );
  }
  async asset(url: string) {
    const u = new URL(url);
    assert(
      this.policy.assets.allowed &&
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.port &&
        this.policy.assets.hosts.includes(u.hostname),
      'Ilustrasi belum diizinkan atau host tidak disetujui.',
      4,
    );
    assert(this.context, 'Browser belum dibuka.');
    return retry(
      async () => {
        await this.pace();
        let response;
        try {
          response = await this.context!.request.get(url, { maxRedirects: 0, timeout: 45000 });
        } catch {
          throw new AppError('Permintaan aset gagal.', 1, true);
        }
        try {
          if (!response.ok()) throw httpError(response.status(), response.headers()['retry-after']);
          assert(
            /^image\/(?:png|jpeg|webp|gif|avif)(?:;|$)/i.test(
              response.headers()['content-type'] ?? '',
            ),
            'MIME aset tidak valid.',
          );
          assert(
            Number(response.headers()['content-length'] ?? 0) <= 20 * 1024 * 1024,
            'Aset terlalu besar.',
          );
          return await response.body();
        } finally {
          await response.dispose();
        }
      },
      this.log,
      (ms) => sleep(ms, this.signal),
    );
  }
}
