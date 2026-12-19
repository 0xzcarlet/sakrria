import type { State } from './models.js';
export interface JobCheckpoint {
  state: State;
  count: number;
  set(state: State, extra?: Record<string, unknown>): Promise<void>;
}
