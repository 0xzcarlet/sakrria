import { sleep } from '../../shared/runtime.js';
import { AppError, assert } from '../../shared/errors.js';
/** Per-worker pacing, a shared in-flight limit, and source-wide verification/cooldown. */
export class SourceLimiter {
  private nextAt: number;
  private stopped = false;
  private active = 0;
  private readonly busy = new Set<string>();
  private readonly workerNextAt = new Map<string, number>();
  private readonly paused = new Set<string>();
  constructor(
    private readonly delay: number,
    private readonly maxConcurrent = 1,
    initial = 0,
    private readonly reserve: (next: number) => Promise<void> = async () => {},
    private readonly signal?: AbortSignal,
    private readonly now = Date.now,
    private readonly wait = sleep,
  ) {
    assert(
      Number.isSafeInteger(maxConcurrent) && maxConcurrent >= 1,
      'Batas request bersamaan harus integer positif.',
    );
    this.nextAt = initial;
  }
  get activeRequests() {
    return this.active;
  }
  get concurrentLimit() {
    return this.maxConcurrent;
  }
  close() {
    this.stopped = true;
  }
  pause(worker: string, waiting: boolean) {
    if (waiting) this.paused.add(worker);
    else this.paused.delete(worker);
  }
  async cooldown(ms: number) {
    this.nextAt = Math.max(this.nextAt, this.now() + ms);
    // Only source-wide cooldown is persisted; normal requests have independent worker clocks.
    await this.reserve(this.nextAt);
  }
  private check(signal?: AbortSignal) {
    if (this.stopped || signal?.aborted || this.signal?.aborted)
      throw new AppError('Operasi dibatalkan.', 130);
  }
  private async acquire(worker: string, signal?: AbortSignal): Promise<() => void> {
    for (;;) {
      this.check(signal);
      if (this.paused.size || this.busy.has(worker) || this.active >= this.maxConcurrent) {
        await this.wait(100, signal ?? this.signal);
        continue;
      }
      const remaining = Math.max(this.nextAt, this.workerNextAt.get(worker) ?? 0) - this.now();
      if (remaining > 0) {
        await this.wait(Math.min(remaining, 1000), signal ?? this.signal);
        continue;
      }
      // No await between checking capacity and reserving it: concurrent callers cannot overbook.
      this.active++;
      this.busy.add(worker);
      this.workerNextAt.set(worker, this.now() + this.delay);
      return () => {
        this.busy.delete(worker);
        this.active--;
      };
    }
  }
  async run<T>(worker: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(worker, signal);
    try {
      this.check(signal);
      return await operation();
    } finally {
      release();
    }
  }
}
