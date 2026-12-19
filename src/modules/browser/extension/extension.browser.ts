import { ExtensionTransport } from './transport.js';
import { waitForPage, pageState } from '../verification.js';
import { type Log } from '../../../shared/logging.js';
import { assert } from '../../../shared/errors.js';
import { canonical } from '../../../shared/urls.js';
import { sleep, httpError, retry } from '../../../shared/runtime.js';
import { sourceUrl } from '../../sources/sakuranovel/url.js';
import type { BrowserPolicy } from '../policy.js';
import type { BrowserSession } from '../ports.js';
export class ExtensionBrowser implements BrowserSession {
  private last = 0;
  private closed = false;
  readonly transport: ExtensionTransport;
  constructor(
    home: string,
    private policy: BrowserPolicy,
    private delay: number,
    private log: Log,
    private verification: (waiting: boolean) => Promise<void>,
    private signal?: AbortSignal,
  ) {
    this.transport = new ExtensionTransport(home, log, signal);
  }
  async open() {
    await this.transport.open();
    await this.transport.request('ping');
    this.log('[CONNECTED] Chrome harian terhubung.');
  }
  async close() {
    this.closed = true;
    await this.transport.close();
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
    let attempt = 0;
    return retry(
      async () => {
        await this.pace();
        let current = await this.transport.request('navigate', {
          url,
          ...(attempt++ > 0 ? { reload: true } : {}),
        });
        assert(
          typeof current?.html === 'string' && typeof current?.url === 'string',
          'Respons halaman ekstensi tidak valid.',
        );
        if (pageState(current.html) === 'normal' && current.http?.status >= 400)
          throw httpError(current.http.status, current.http.retryAfter);
        let initial = true;
        return waitForPage(
          {
            content: async () => {
              if (initial) {
                initial = false;
                return current.html;
              }
              current = await this.transport.request('snapshot');
              assert(
                typeof current?.html === 'string' && typeof current?.url === 'string',
                'Snapshot ekstensi tidak valid.',
              );
              return current.html;
            },
            url: () => current.url,
            isClosed: () => this.closed,
          },
          canonical(url),
          ready,
          async () => {
            await this.verification(true);
            this.log('[PAUSED] Selesaikan verifikasi manual di tab Chrome terhubung.');
          },
          async () => {
            await this.verification(false);
            this.log('[RESUME] Halaman target valid.');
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
      'Aset belum diizinkan untuk host ini.',
      4,
    );
    return retry(
      async () => {
        await this.pace();
        const data = await this.transport.request('asset', { url });
        assert(
          typeof data?.base64 === 'string' &&
            data.base64.length <= 28 * 1024 * 1024 &&
            /^image\/(png|jpeg|webp|gif|avif)(;|$)/i.test(data.mime),
          'Respons/MIME aset ekstensi tidak valid.',
        );
        const bytes = Buffer.from(data.base64, 'base64');
        assert(bytes.length > 0 && bytes.length <= 20 * 1024 * 1024, 'Ukuran aset tidak valid.');
        return bytes;
      },
      this.log,
      (ms) => sleep(ms, this.signal),
    );
  }
}
