import { sleep } from '../../shared/runtime.js';
import { AppError } from '../../shared/errors.js';
export class SourceLimiter {
  private nextAt: number;
  private tail: Promise<void> = Promise.resolve();
  private stopped = false;
  close() {
    this.stopped = true;
  }
  private paused = new Set<string>();
  constructor(
    private readonly delay: number,
    initial = 0,
    private readonly reserve: (next: number) => Promise<void> = async () => {},
    private readonly signal?: AbortSignal,
    private readonly now = Date.now,
    private readonly wait = sleep,
  ) {
    this.nextAt = initial;
  }
  pause(worker: string, waiting: boolean) {
    if (waiting) this.paused.add(worker);
    else this.paused.delete(worker);
  }
  async cooldown(ms: number) {
    this.nextAt = Math.max(this.nextAt, this.now() + ms);
    await this.reserve(this.nextAt);
  }
  async permit(signal?: AbortSignal) {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await previous;
      for (;;) {
        if (this.stopped || signal?.aborted || this.signal?.aborted)
          throw new AppError('Operasi dibatalkan.', 130);
        if (this.paused.size) {
          await this.wait(100, signal ?? this.signal);
          continue;
        }
        const remaining = this.nextAt - this.now();
        if (remaining > 0) {
          await this.wait(Math.min(remaining, 1000), signal ?? this.signal);
          continue;
        }
        await this.reserve(this.now() + this.delay);
        if (this.stopped || signal?.aborted || this.signal?.aborted)
          throw new AppError('Operasi dibatalkan.', 130);
        if (this.paused.size || this.nextAt > this.now()) continue;
        this.nextAt = this.now() + this.delay;
        return;
      }
    } finally {
      release();
    }
  }
}
