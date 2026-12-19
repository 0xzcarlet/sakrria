import type { State } from './models.js';
import type { JobCheckpoint } from './ports.js';
import type { JobRepository } from '../storage/ports.js';
export class CheckpointService implements JobCheckpoint {
  state: State = 'PREFLIGHT';
  count = 0;
  constructor(private readonly repository: JobRepository) {}
  async set(state: State, extra: Record<string, unknown> = {}) {
    this.state = state;
    await this.repository.writeDocument('checkpoint', {
      schemaVersion: 1,
      state,
      validCount: this.count,
      updatedAt: new Date().toISOString(),
      ...extra,
    });
  }
}
