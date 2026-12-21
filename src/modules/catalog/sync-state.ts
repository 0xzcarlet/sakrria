import type { StoredAsset } from './models.js';
export interface KnownChapter {
  id: string;
  url: string;
  rawLabel: string;
  listedDate: string | null;
  complete: boolean;
  retryRequired: boolean;
  terminalFailure?: boolean;
  current: boolean;
}
export interface CatalogSyncState {
  chapters: KnownChapter[];
  coverSourceUrl: string | null;
  cover: StoredAsset | null;
}
export interface SyncResult {
  status: 'unchanged' | 'complete' | 'partial' | 'metadata_only';
  discovered: number;
  saved: number;
  failed?: number;
  skipped: number;
  added: number;
  changed: number;
  removed: number;
  pending: number;
  remaining: number;
}
