import type { ChapterRef, Manifest, RawChapter } from '../novel/models.js';
export interface Source {
  setReview?(review: OrderReview | null): void;
  discover(): Promise<Manifest>;
  chapter(ref: ChapterRef): Promise<RawChapter>;
  asset(url: string): Promise<Uint8Array>;
  close?(): Promise<void>;
}

import type { Evidence, OrderReview } from '../novel/models.js';
export interface InspectionSource {
  inspect(ref: ChapterRef, fingerprint: string): Promise<Evidence>;
  inspectAndRead?(
    ref: ChapterRef,
    fingerprint: string,
  ): Promise<{ evidence: Evidence; raw: RawChapter }>;
  asset?(url: string): Promise<Uint8Array>;
}
export function supportsInspection(source: Source): source is Source & InspectionSource {
  return 'inspect' in source && typeof source.inspect === 'function';
}
