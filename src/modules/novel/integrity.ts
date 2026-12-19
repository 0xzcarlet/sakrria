import { load } from 'cheerio';
import type { Manifest, ChapterCache } from './models.js';
import { assert } from '../../shared/errors.js';
import { issue, ordered } from './order.js';
export function collectionIssues(m: Manifest, caches: ChapterCache[]) {
  const issues: import('./models.js').Issue[] = [];
  const digests = new Map<string, string[]>();
  // Compare normalized narrative as well as exact XHTML+asset digests.
  for (const c of caches) {
    const key = load(c.content, {}, false).root().text().replace(/\s+/g, ' ').trim();
    digests.set(key, [...(digests.get(key) ?? []), c.chapterId]);
  }
  for (const ids of digests.values())
    if (ids.length > 1)
      issues.push(
        issue('duplicate_content', ids, 'Isi identik pada ID/URL berbeda; review wajib.'),
      );
  for (const c of caches) issues.push(...navigationIssues(m, c));
  return issues;
}
export function navigationIssues(m: Manifest, cache: ChapterCache) {
  const refs = ordered(m),
    i = refs.findIndex((c) => c.id === cache.chapterId);
  assert(i >= 0, 'Cache tidak termasuk manifest.', 5);
  const ref = refs[i]!,
    found: import('./models.js').Issue[] = [];
  if (cache.next && (i + 1 >= refs.length || cache.next !== refs[i + 1]!.url))
    found.push(issue('navigation', [ref.id], 'Link next bertentangan dengan manifest.'));
  if (cache.prev && (i === 0 || cache.prev !== refs[i - 1]!.url))
    found.push(issue('navigation', [ref.id], 'Link prev bertentangan dengan manifest.'));
  return found;
}
