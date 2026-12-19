import { ExtensionTransport, type WorkerScope } from './transport.js';
import { ExtensionBrowser } from './extension.browser.js';
import type { BrowserPolicy } from '../policy.js';
import type { Log } from '../../../shared/logging.js';
import { SourceLimiter } from '../source-limiter.js';
import { assert } from '../../../shared/errors.js';
export class ExtensionPool {
  readonly transport: ExtensionTransport;
  private pooled = false;
  constructor(
    private readonly home: string,
    private readonly policy: BrowserPolicy,
    private readonly delay: number,
    private readonly log: Log,
    readonly limiter: SourceLimiter,
    private readonly signal: AbortSignal,
  ) {
    this.transport = new ExtensionTransport(home, log, signal);
  }
  async open() {
    await this.transport.open();
    const ping = await this.transport.request('ping');
    this.log('[CONNECTED] Chrome harian terhubung.');
    return ping?.capabilities?.includes('worker-pool-v1') === true;
  }
  discovery() {
    return new ExtensionBrowser(
      this.home,
      this.policy,
      this.delay,
      this.log,
      async (waiting) => {
        this.limiter.pause('discovery', waiting);
        this.log(
          waiting ? '[PAUSED] Selesaikan verifikasi di tab discovery.' : '[RESUME] Discovery siap.',
        );
      },
      this.signal,
      {
        workerId: 'discovery',
        transport: this.transport,
        scope: () => undefined,
        limiter: this.limiter,
      },
    );
  }
  async init(count: number, limit: number, capable: boolean) {
    assert(
      count === 1 || capable,
      'Ekstensi belum mendukung worker pool. Reload ekstensi terbaru.',
    );
    if (capable) {
      await this.transport.request('workers:init', { count, limit });
      this.pooled = true;
    }
  }
  async assign(scope: WorkerScope) {
    if (this.pooled) await this.transport.request('worker:assign', scope);
  }
  async cancel(workerId: string) {
    this.limiter.pause(workerId, false);
    if (this.pooled) await this.transport.request('worker:cancel', { workerId });
  }
  async release(workerId: string) {
    if (this.pooled) await this.transport.request('worker:release', { workerId });
  }
  async abort() {
    this.limiter.close();
    await this.transport.close();
  }
  async reset(workerId: string) {
    this.limiter.pause(workerId, false);
    if (this.pooled) await this.transport.request('worker:reset', { workerId });
  }
  browser(
    workerId: string,
    scope: () => WorkerScope | undefined,
    signal: AbortSignal,
    verification: (waiting: boolean) => Promise<void>,
  ) {
    return new ExtensionBrowser(
      this.home,
      this.policy,
      this.delay,
      this.log,
      async (waiting) => {
        this.limiter.pause(workerId, waiting);
        await verification(waiting);
        if (this.pooled) await this.transport.request('worker:status', { workerId, waiting });
        this.log(
          waiting
            ? `[${workerId}] PAUSED: selesaikan verifikasi manual pada tab worker.`
            : `[${workerId}] RESUME`,
        );
      },
      signal,
      {
        workerId,
        transport: this.transport,
        scope: () => (this.pooled ? scope() : undefined),
        limiter: this.limiter,
      },
    );
  }
  async close() {
    try {
      if (this.pooled) await this.transport.request('workers:close');
    } finally {
      await this.transport.close();
    }
  }
}
