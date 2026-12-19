import type { CrawlQueue, RunHandle, PoolWorker, QueueStatus } from './queue.js';
import { HEARTBEAT_MS } from './queue.js';
import type { SyncOptions } from './sync.service.js';
import type { Log } from '../../shared/logging.js';
import { AppError } from '../../shared/errors.js';
import { sleep } from '../../shared/runtime.js';
import { catalogErrorMessage, fatalCrawlError } from './errors.js';
export interface WorkerPoolDependencies {
  queue: CrawlQueue;
  worker(id: string, signal: AbortSignal): Promise<PoolWorker>;
  discover(): Promise<string[]>;
  log: Log;
  cancelAll?: () => Promise<void>;
  persist(status: QueueStatus): Promise<void>;
}
export class CatalogWorkerPool {
  constructor(private readonly deps: WorkerPoolDependencies) {}
  async run(run: RunHandle, count: number, options: SyncOptions = {}): Promise<QueueStatus> {
    const controller = new AbortController();
    const workers: PoolWorker[] = [];
    let fatal: unknown;
    let beating = false;
    let pauseTask: Promise<void> | undefined;
    const pause = (message: string) => (pauseTask ??= this.deps.queue.pause(run, message));
    const stop = () => {
      controller.abort();
      // Fence writes and release ownership even while browser cancellation is still pending.
      void pause('Run diinterupsi.').catch(() => {});
      void this.deps.cancelAll?.().catch(() => {});
      for (const worker of workers) void worker.cancel().catch(() => {});
    };
    options.signal?.addEventListener('abort', stop, { once: true });
    if (options.signal?.aborted) stop();
    let reporting: Promise<void> = Promise.resolve();
    const publish = () => {
      const next = reporting.then(async () => {
        const status = await this.deps.queue.status(run.id);
        if (status) {
          try {
            await this.deps.persist(status);
          } catch {
            throw new AppError('Laporan tidak dapat disimpan; run dihentikan.', 130);
          }
        }
      });
      reporting = next.catch(() => {});
      return next;
    };
    const fail = (error: unknown) => {
      fatal ??= error;
      controller.abort();
      void this.deps.cancelAll?.().catch(() => {});
      for (const w of workers) void w.cancel().catch(() => {});
    };
    let heartbeatTask: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (beating || controller.signal.aborted) return;
      beating = true;
      heartbeatTask = this.deps.queue
        .heartbeat(run)
        .catch(fail)
        .finally(() => {
          beating = false;
        });
    }, HEARTBEAT_MS);
    try {
      if (controller.signal.aborted) throw new AppError('Run diinterupsi.', 130);
      if (!run.discoveryComplete) {
        const urls = await this.deps.discover();
        if (controller.signal.aborted) throw new AppError('Run diinterupsi.', 130);
        await this.deps.queue.enqueue(run, urls);
        await this.deps.queue.ready(run);
      }
      const loops = Array.from({ length: count }, async (_, index) => {
        const id = `worker-${index + 1}`;
        const worker = await this.deps.worker(id, controller.signal);
        workers.push(worker);
        while (!controller.signal.aborted) {
          const lease = await this.deps.queue.claim(run, id);
          if (!lease) {
            if (!(await this.deps.queue.outstanding(run))) return;
            await sleep(1000, controller.signal);
            continue;
          }
          this.deps.log(`[${id}] START ${lease.url}`);
          try {
            const result = await worker.sync(lease, {
              ...options,
              signal: controller.signal,
              onProgress: async (progress) => {
                await this.deps.queue.progress(lease, progress);
                await publish();
              },
            });
            if (controller.signal.aborted) throw new AppError('Run diinterupsi.', 130);
            await this.deps.queue.finish(lease, result);
            this.deps.log(
              `[${id}] ${result.status} | saved ${result.saved} | cached ${result.skipped}`,
            );
          } catch (error) {
            if (controller.signal.aborted || fatalCrawlError(error, controller.signal)) throw error;
            const retry = error instanceof AppError && 'workerTabClosed' in error;
            await worker.cancel();
            await this.deps.queue.fail(lease, catalogErrorMessage(error), retry);
            this.deps.log(`[${id}] ${retry ? 'RETRY' : 'FAILED'} | ${catalogErrorMessage(error)}`);
            await worker.reset();
          }
          await publish();
        }
      });
      await Promise.allSettled(
        loops.map((task) =>
          task.catch((error) => {
            fail(error);
            throw error;
          }),
        ),
      );
      if (fatal) throw fatal;
      if (controller.signal.aborted) throw new AppError('Run diinterupsi.', 130);
      clearInterval(timer);
      await heartbeatTask;
      if (fatal) throw fatal;
      await this.deps.queue.complete(run);
      await publish();
      return (await this.deps.queue.status(run.id))!;
    } catch (error) {
      clearInterval(timer);
      controller.abort();
      await Promise.allSettled(workers.map((w) => w.cancel()));
      await heartbeatTask;
      await this.deps.cancelAll?.().catch(() => {});
      await pause(catalogErrorMessage(error));
      await publish();
      throw error;
    } finally {
      clearInterval(timer);
      options.signal?.removeEventListener('abort', stop);
      await Promise.allSettled(workers.map((w) => w.cancel()));
    }
  }
}
