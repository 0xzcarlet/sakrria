export type ChapterKind = 'prologue' | 'main' | 'extra' | 'side_story' | 'unknown';
export interface ChapterRef {
  id: string;
  url: string;
  rawLabel: string;
  rawIndex: number;
  numberCandidates: string[];
  kind: ChapterKind;
  sequenceIndex: number | null;
  sourceRevision?: string;
}
export interface Issue {
  id: string;
  type: string;
  ids: string[];
  detail: string;
}
export interface OrderReview {
  version: 1 | 2;
  auditFingerprint?: string;
  inventoryFingerprint: string;
  orderedIds: string[];
  exclusions: { id: string; reason: string }[];
  acceptedSourceGaps: { label: string; evidence: string }[];
  conflictResolutions: {
    issueId: string;
    evidence: string;
    disposition?: 'verified_order' | 'numbering_only' | 'confirmed_source_gap';
  }[];
  headingAliases?: { id: string; heading: string; evidenceDigest: string }[];
}
export interface Manifest {
  schemaVersion: 1;
  seriesId: string;
  sourceUrl: string;
  title: string;
  author: string | null;
  language: string;
  discoveredAt: string;
  inventoryFingerprint: string;
  orderFingerprint: string | null;
  orderStatus: 'needs_review' | 'verified';
  sourceCompleteness: 'verified_available_inventory' | 'confirmed_gaps';
  chapters: ChapterRef[];
  excluded: { id: string; reason: string }[];
  issues: Issue[];
  review: OrderReview | null;
  cover?: string;
  sourceStatus?: string | null;
  discovery?: { duplicateUrls: number; pages: number };
}
export interface Asset {
  path: string;
  mime: string;
  digest: string;
}
export interface ChapterCache {
  schemaVersion: 1;
  chapterId: string;
  sourceUrl: string;
  inventoryFingerprint: string;
  contentHash: string;
  fetchedAt: string;
  snapshotAt: string;
  sourceRevision?: string;
  content: string;
  assets: Asset[];
  status: 'complete';
  inspectionEvidence?: import('./inspection.js').Evidence;
  next?: string;
  prev?: string;
}
export interface RawChapter {
  html: string;
  next?: string;
  prev?: string;
  sourceRevision?: string;
}
export type State =
  | 'PREFLIGHT'
  | 'DISCOVERING'
  | 'AUDITING'
  | 'COLLECTING'
  | 'VALIDATING'
  | 'BUILDING'
  | 'COMPLETE'
  | 'NEEDS_REVIEW'
  | 'WAITING_VERIFICATION'
  | 'PAUSED'
  | 'FAILED'
  | 'BLOCKED';
export type Log = (message: string) => void;
export class AppError extends Error {
  constructor(
    message: string,
    public exitCode = 1,
    public retryable = false,
    public retryAfter = 0,
  ) {
    super(message);
  }
}
