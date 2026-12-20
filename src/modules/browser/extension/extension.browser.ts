import type { SourceLimiter } from '../source-limiter.js';
import { ExtensionTransport, type WorkerScope } from './transport.js';
import { waitForPage, pageState } from '../verification.js';
import { type Log } from '../../../shared/logging.js';
import { assert, AppError } from '../../../shared/errors.js';
import { canonical } from '../../../shared/urls.js';
import { sleep, httpError, retry } from '../../../shared/runtime.js';
import { sourceUrl } from '../../sources/sakuranovel/url.js';
import { validateAssetUrl, type BrowserPolicy } from '../policy.js';
import type { BrowserSession } from '../ports.js';
export interface ExtensionChannel {
  workerId: string;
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
    await sleep(
      Math.max(0, Math.max(this.delay, this.policy.minDelayMs) - (Date.now() - this.last)),
      this.signal,
    );
    this.last = Date.now();
  }
  private async controlledRequest(method: 'navigate' | 'asset', params: unknown, backoff: number) {
    const request = async () => {
      const channel = this.channel;
      const started = Date.now();
      if (channel)
        this.log(
          `[${channel.workerId}] [REQUEST START] ${method} | aktif ${channel.limiter.activeRequests}/${channel.limiter.concurrentLimit}`,
        );
      try {
        const data = await this.transport.request(method, params, this.channel?.scope());
        if (method === 'navigate' && typeof data?.html === 'string') {
          const state = pageState(data.html);
          // Block new requests before releasing this slot when verification/access denial appears.
          if (state !== 'normal' && this.channel)
            this.channel.limiter.pause(this.channel.workerId, true);
          if (state === 'normal' && data.http?.status >= 400)
            throw httpError(data.http.status, data.http.retryAfter);
        }
        return data;
      } catch (error) {
        if (this.channel && error instanceof AppError && error.retryable)
          await this.channel.limiter.cooldown(Math.max(backoff, error.retryAfter));
        throw error;
      } finally {
        if (channel)
          this.log(`[${channel.workerId}] [REQUEST END] ${method} | ${Date.now() - started}ms`);
      }
    };
    if (this.channel) return this.channel.limiter.run(this.channel.workerId, request, this.signal);
    await this.pace();
    return request();
  }
  async navigate(url: string, ready: (html: string) => boolean) {
    sourceUrl(url);
    let attempt = 0;
    return retry(
      async () => {
        const backoff = [5000, 15000, 45000][Math.min(attempt, 2)]!;
        let current = await this.controlledRequest(
          'navigate',
          {
            url,
            ...(attempt++ > 0 ? { reload: true } : {}),
          },
          backoff,
        );
        assert(
          typeof current?.html === 'string' && typeof current?.url === 'string',
          'Respons halaman ekstensi tidak valid.',
        );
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
        await sleep(ms, this.signal);
      },
    );
  }

  async asset(url: string) {
    validateAssetUrl(url, this.policy);
    let attempt = 0;
    return retry(
      async () => {
        const backoff = [5000, 15000, 45000][Math.min(attempt++, 2)]!;
        const data = await this.controlledRequest('asset', { url }, backoff);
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
        await sleep(ms, this.signal);
      },
    );
  }
}
