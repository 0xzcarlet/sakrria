import type { SyncOptions } from './sync.service.js';
import type { SyncResult } from './sync-state.js';
export const LEASE_SECONDS = 120;
export const HEARTBEAT_MS = 10000;
export interface JobLease {
  runId: string;
  coordinatorId: string;
  jobId: string;
  workerId: string;
  version: string;
  url: string;
}
export interface RunHandle {
  id: string;
  coordinatorId: string;
  sourceId: string;
  discoveryComplete: boolean;
  nextRequestAt: number;
}
export interface QueueStatus {
  id: string;
  state: string;
  started_at: Date | string;
  finished_at: Date | string | null;
  options: Record<string, unknown>;
  jobs: Record<string, number>;
  progress: unknown[];
  last_error: string | null;
}
export interface CrawlQueue {
  start(
    sourceId: string,
    startUrl: string,
    options: Record<string, unknown>,
    newRun?: boolean,
  ): Promise<RunHandle>;
  enqueue(run: RunHandle, urls: string[]): Promise<void>;
  ready(run: RunHandle): Promise<void>;
  claim(run: RunHandle, workerId: string): Promise<JobLease | null>;
  heartbeat(run: RunHandle): Promise<void>;
  progress(lease: JobLease, progress: unknown): Promise<void>;
  verification(lease: JobLease, waiting: boolean): Promise<void>;
  finish(lease: JobLease, result: SyncResult): Promise<void>;
  fail(lease: JobLease, message: string, retry: boolean): Promise<void>;
  outstanding(run: RunHandle): Promise<number>;
  pause(run: RunHandle, message: string): Promise<void>;
  complete(run: RunHandle): Promise<void>;
  reserve(run: RunHandle, nextAt: number): Promise<void>;
  status(runId?: string): Promise<QueueStatus | null>;
}
export interface PoolWorker {
  sync(lease: JobLease, options: SyncOptions): Promise<SyncResult>;
  cancel(): Promise<void>;
  reset(): Promise<void>;
}
