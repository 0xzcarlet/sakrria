import type { Asset, ChapterCache, ChapterRef, Evidence, Manifest } from '../novel/models.js';
export type JobDocument =
  | 'manifest'
  | 'checkpoint'
  | 'order-audit'
  | 'order-review'
  | 'order-review.previous'
  | 'order-evidence'
  | 'cover'
  | 'report'
  | 'epubcheck-report';
/** Persistence boundary for the existing snapshot/resume workflow. */
export interface JobRepository {
  location(document: JobDocument): string;
  hasDocument(document: JobDocument): Promise<boolean>;
  readDocument<T>(document: JobDocument): Promise<T>;
  writeDocument(document: JobDocument, value: unknown): Promise<void>;
  getChapter(manifest: Manifest, chapter: ChapterRef): Promise<ChapterCache | null>;
  putChapter(chapter: ChapterCache): Promise<void>;
  getEvidence(id: string): Promise<Evidence | null>;
  putEvidence(evidence: Evidence): Promise<void>;
  readAsset(asset: Asset): Promise<Uint8Array>;
}
