import type { ChapterRef, Manifest, RawChapter } from '../types.js';
export interface Source {
  discover(): Promise<Manifest>;
  chapter(ref: ChapterRef): Promise<RawChapter>;
  asset(url: string): Promise<Uint8Array>;
  close?(): Promise<void>;
}
