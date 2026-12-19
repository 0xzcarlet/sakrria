import { load } from 'cheerio';
import type { ChapterCache, Manifest, ChapterRef } from '../novel/models.js';
import { assert } from '../../shared/errors.js';
import { contentHash, validateContent } from '../content/sanitizer.js';
export function validateChapterRecord(m: Manifest, c: ChapterRef, v: ChapterCache) {
  assert(
    v.schemaVersion === 1 &&
      v.status === 'complete' &&
      v.chapterId === c.id &&
      v.sourceUrl === c.url &&
      v.inventoryFingerprint === m.inventoryFingerprint &&
      v.snapshotAt === m.discoveredAt &&
      Array.isArray(v.assets) &&
      Number.isFinite(Date.parse(v.fetchedAt)),
    'Cache identity/schema tidak valid.',
    5,
  );
  validateContent(v.content);
  assert(v.contentHash === contentHash(v.content, v.assets), 'Cache digest tidak valid.', 5);
  const $ = load(v.content, {}, false);
  for (const img of $('img').toArray())
    assert(
      v.assets.some((a) => a.path === $(img).attr('src')),
      'Aset cache hilang.',
      5,
    );
}
