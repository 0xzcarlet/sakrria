import type { SourceLimiter } from '../source-limiter.js';
import { ExtensionTransport, type WorkerScope } from './transport.js';
import { waitForPage, pageState } from '../verification.js';
import { type Log } from '../../../shared/logging.js';
import { assert } from '../../../shared/errors.js';
import { canonical } from '../../../shared/urls.js';
import { sleep, httpError, retry } from '../../../shared/runtime.js';
import { sourceUrl } from '../../sources/sakuranovel/url.js';
import { validateAssetUrl, type BrowserPolicy } from '../policy.js';
import type { BrowserSession } from '../ports.js';
export interface ExtensionChannel {
  transport: ExtensionTransport;
  scope: () => WorkerScope | undefined;
  limiter: SourceLimiter;
}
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
    private channel?: ExtensionChannel,
  ) {
    this.transport = channel?.transport ?? new ExtensionTransport(home, log, signal);
  }
  async open() {
    if (this.channel) return;
    await this.transport.open();
    await this.transport.request('ping');
    this.log('[CONNECTED] Chrome harian terhubung.');
  }
  async close() {
    this.closed = true;
    if (!this.channel) await this.transport.close();
  }
  private async pace() {
    if (this.channel) return this.channel.limiter.permit(this.signal);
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
        let current = await this.transport.request(
          'navigate',
          {
            url,
            ...(attempt++ > 0 ? { reload: true } : {}),
          },
          this.channel?.scope(),
        );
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
              current = await this.transport.request('snapshot', {}, this.channel?.scope());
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
      async (ms) => {
        await this.channel?.limiter.cooldown(ms);
        await sleep(ms, this.signal);
      },
    );
  }

  async asset(url: string) {
    validateAssetUrl(url, this.policy);
    return retry(
      async () => {
        await this.pace();
        const data = await this.transport.request('asset', { url }, this.channel?.scope());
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
      async (ms) => {
        await this.channel?.limiter.cooldown(ms);
        await sleep(ms, this.signal);
      },
    );
  }
}
