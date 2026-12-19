import net, { type Socket, type Server } from 'node:net';
import { chmod, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../shared/errors.js';
import { type Log } from '../../../shared/logging.js';
import { httpError } from '../../../shared/runtime.js';
import { frame, FrameDecoder } from './protocol.js';
export interface WorkerScope {
  workerId: string;
  jobId: string;
  leaseVersion: string;
}
export class WorkerTabClosedError extends AppError {
  readonly workerTabClosed = true;
  constructor() {
    super('Tab worker ditutup; job akan dicoba ulang.', 1);
  }
}
export const bridgePath = (home: string) => join(home, 'extension.sock');
export class ExtensionTransport {
  private server?: Server;
  private socket?: Socket;
  private id = 0;
  private pending = new Map<
    number,
    {
      resolve: (v: any) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      scope?: WorkerScope;
    }
  >();
  private rejectOpen?: (e: Error) => void;
  private stopped = false;
  constructor(
    private home: string,
    private log: Log,
    private signal?: AbortSignal,
  ) {}
  async open() {
    if (process.platform === 'win32')
      throw new AppError(
        'Bridge ekstensi versi ini mendukung macOS/Linux. Installer native Windows belum tersedia.',
        2,
      );
    let token: string;
    try {
      token = (await readFile(join(this.home, 'extension-token'), 'utf8')).trim();
    } catch {
      throw new AppError(
        'Native host belum disiapkan. Jalankan npm run extension:setup terlebih dahulu.',
        2,
      );
    }
    if (!/^[a-f0-9]{64}$/.test(token))
      throw new AppError('Token bridge tidak valid. Jalankan ulang extension:setup.', 2);
    const endpoint = bridgePath(this.home);
    await rm(endpoint, { force: true });
    const connected = new Promise<void>((resolve, reject) => {
      this.rejectOpen = reject;
      this.server = net.createServer((socket) => {
        const decoder = new FrameDecoder();
        let authorized = false;
        const authTimer = setTimeout(() => socket.destroy(), 5000);
        socket.on('data', (chunk) => {
          try {
            for (const value of decoder.push(chunk)) {
              const m = value as any;
              if (!authorized) {
                const offered =
                    typeof m?.token === 'string' ? Buffer.from(m.token) : Buffer.alloc(0),
                  expected = Buffer.from(token);
                if (
                  this.socket ||
                  m?.type !== 'hello' ||
                  offered.length !== expected.length ||
                  !timingSafeEqual(offered, expected)
                ) {
                  socket.destroy();
                  return;
                }
                authorized = true;
                clearTimeout(authTimer);
                this.socket = socket;
                socket.write(frame({ type: 'ready', version: 1 }));
                resolve();
                continue;
              }
              if (!m || !Number.isSafeInteger(m.id)) throw new Error('Protocol');
              const p = this.pending.get(m.id);
              if (!p) continue;
              if (
                p.scope &&
                (m.workerId !== p.scope.workerId ||
                  m.jobId !== p.scope.jobId ||
                  m.leaseVersion !== p.scope.leaseVersion)
              )
                throw new Error('Worker response mismatch');
              clearTimeout(p.timer);
              this.pending.delete(m.id);
              if (m.ok === true) p.resolve(m.result);
              else if (p.scope && m.kind === 'tab_closed') p.reject(new WorkerTabClosedError());
              else if (Number.isInteger(m.status) && m.status >= 400 && m.status <= 599)
                p.reject(
                  httpError(m.status, typeof m.retryAfter === 'string' ? m.retryAfter : undefined),
                );
              else
                p.reject(
                  new AppError(
                    'Ekstensi gagal: ' +
                      ({ 4: 'domain/akses ditolak', 130: 'tab ditutup atau koneksi terputus' }[
                        Number(m.code)
                      ] ?? 'halaman atau resource tidak tersedia'),
                    m.code === 4 ? 4 : m.code === 130 ? 130 : 1,
                  ),
                );
            }
          } catch {
            socket.destroy();
          }
        });
        socket.on('error', () => {});
        socket.on('close', () => {
          clearTimeout(authTimer);
          if (this.socket === socket) {
            this.socket = undefined;
            this.fail(new AppError('Koneksi ekstensi terputus; progres tersimpan.', 130));
          }
        });
      });
      this.server.once('error', () => reject(new AppError('Bridge lokal gagal dibuka.')));
      this.server.listen(endpoint, async () => {
        try {
          await chmod(endpoint, 0o600);
          this.log('[CONNECT] Buka ekstensi di tab SakuraNovel, lalu klik Hubungkan.');
        } catch {
          reject(new AppError('Permission bridge lokal gagal.'));
        }
      });
    });
    this.signal?.addEventListener('abort', this.abort, { once: true });
    if (this.signal?.aborted) this.abort();
    await connected;
  }
  private abort = () => {
    void this.close();
  };
  private fail(error: Error) {
    this.rejectOpen?.(error);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }
  request(method: string, params: unknown = {}, scope?: WorkerScope): Promise<any> {
    if (!this.socket || this.stopped)
      return Promise.reject(new AppError('Ekstensi belum terhubung.', 130));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AppError('Ekstensi tidak merespons; antrean dihentikan.', 130));
      }, 90000);
      this.pending.set(id, { resolve, reject, timer, scope });
      this.socket!.write(frame({ id, method, params, ...scope }));
    });
  }
  async close() {
    if (this.stopped) return;
    this.stopped = true;
    this.signal?.removeEventListener('abort', this.abort);
    this.fail(new AppError('Bridge dihentikan.', 130));
    this.socket?.destroy();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      await rm(bridgePath(this.home), { force: true });
    }
  }
}
