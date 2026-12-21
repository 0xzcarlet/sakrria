import type { CatalogSyncState } from './sync-state.js';
import type {
  CatalogSnapshot,
  CatalogChapter,
  ChapterPage,
  StoredContent,
  StoredAsset,
} from './models.js';
export interface CatalogSource {
  discover(url: string): Promise<CatalogSnapshot>;
  chapter(ref: CatalogChapter): Promise<ChapterPage>;
  asset(url: string): Promise<Uint8Array>;
}
export interface CatalogRepository {
  getSyncState(novelId: string): Promise<CatalogSyncState | null>;
  saveInventory(snapshot: CatalogSnapshot, cover: StoredAsset | null): Promise<void>;
  hasContent(id: string): Promise<boolean>;
  saveContent(novelId: string, ref: CatalogChapter, content: StoredContent): Promise<void>;
  recordFailure(id: string, message: string, terminal?: boolean): Promise<void>;
}
export interface CatalogAssetStore {
  prepare?(asset: StoredAsset): Promise<StoredAsset>;
  put(url: string): Promise<StoredAsset>;
  verify(asset: StoredAsset): Promise<boolean>;
}
