import type { Manifest } from '../novel/models.js';
import type { State } from './models.js';
import type { JobRepository } from '../storage/ports.js';
import type { BookOutput } from '../epub/ports.js';
import { assert } from '../../shared/errors.js';
import { validateManifest, ordered } from '../novel/order.js';
interface CheckpointRecord {
  state: State;
  snapshotAt?: string;
  inventoryFingerprint?: string;
  orderFingerprint?: string;
  output?: string;
  outputHash?: string;
}
export class StatusService {
  constructor(
    private readonly repository: JobRepository,
    private readonly output: Pick<BookOutput, 'digest'>,
  ) {}
  async get() {
    assert(
      await this.repository.hasDocument('manifest'),
      'Belum ada snapshot lokal untuk sumber ini.',
      2,
    );
    const m = await this.repository.readDocument<Manifest>('manifest');
    let valid = 0,
      verified = true;
    try {
      validateManifest(m);
    } catch {
      verified = false;
    }
    const refs = verified ? ordered(m) : m.chapters;
    for (const c of refs) if (await this.repository.getChapter(m, c)) valid++;
    let checkpoint: CheckpointRecord | null = null;
    try {
      checkpoint = await this.repository.readDocument<CheckpointRecord>('checkpoint');
    } catch {}
    const outputValid =
      !!checkpoint?.output &&
      !!checkpoint.outputHash &&
      checkpoint.outputHash === (await this.output.digest(checkpoint.output));
    const complete =
      verified &&
      valid === refs.length &&
      checkpoint?.state === 'COMPLETE' &&
      checkpoint.snapshotAt === m.discoveredAt &&
      checkpoint.inventoryFingerprint === m.inventoryFingerprint &&
      checkpoint.orderFingerprint === m.orderFingerprint &&
      outputValid;
    return {
      snapshotAt: m.discoveredAt,
      orderStatus: verified ? 'verified' : 'needs_review',
      sourceCompleteness: m.sourceCompleteness,
      valid,
      required: refs.length,
      state: complete
        ? 'COMPLETE'
        : !verified
          ? 'NEEDS_REVIEW'
          : checkpoint?.state === 'COMPLETE'
            ? 'INCOMPLETE'
            : (checkpoint?.state ?? 'PAUSED'),
      freshness: 'snapshot_only',
    };
  }
}
