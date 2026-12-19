import { load } from 'cheerio';
import { plainText } from '../../content/plain-text.js';
import { assert } from '../../../shared/errors.js';
import { hash } from '../../../shared/hash.js';
import { sourceUrl } from './url.js';
import type { NovelMetadata, Taxonomy } from '../../catalog/models.js';
const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
export function parseDate(raw: string | null): string | null {
  if (!raw) return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}
function timestamp(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
export function pagePublication(html: string, url: string) {
  const $ = load(html);
  let fallback: Record<string, unknown> = {};
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(script).text());
      const nodes = Array.isArray(data)
        ? data
        : Array.isArray(data['@graph'])
          ? data['@graph']
          : [data];
      for (const node of nodes) {
        if (!node || !['WebPage', 'BlogPosting'].includes(node['@type'])) continue;
        const identity = node.url ?? node['@id'];
        if (typeof identity === 'string' && identity.split('#')[0] === url)
          fallback = { ...fallback, ...node };
      }
    } catch {
      /* malformed unrelated structured data is not publication evidence */
    }
  }
  const meta = (name: string) => $(`meta[property="${name}"]`).attr('content');
  const uploader = fallback.author;
  return {
    source_published_at:
      timestamp(meta('article:published_time')) ??
      timestamp(typeof fallback.datePublished === 'string' ? fallback.datePublished : undefined),
    source_updated_at:
      timestamp(meta('article:modified_time')) ??
      timestamp(meta('og:updated_time')) ??
      timestamp(typeof fallback.dateModified === 'string' ? fallback.dateModified : undefined),
    uploader_name:
      typeof uploader === 'object' &&
      uploader &&
      'name' in uploader &&
      typeof uploader.name === 'string'
        ? compact(uploader.name)
        : ($('meta[name="twitter:data1"]').attr('content') ?? null),
  };
}
export function parseNovelMetadata(html: string, inputUrl: string): NovelMetadata {
  const $ = load(html),
    url = sourceUrl(inputUrl, true);
  const canonical = $('link[rel=canonical]').attr('href');
  assert(!canonical || sourceUrl(canonical, true) === url, 'Canonical seri berbeda.', 3);
  const title = compact(
    $('.series-title h1,.series-title h2').first().text() || $('h1').first().text(),
  );
  assert(
    title && $('.series-infolist').length && $('.series-synops').length,
    'Metadata katalog seri tidak lengkap.',
  );
  const info = new Map<string, string>();
  $('.series-infolist li').each((_, n) => {
    const label = compact($(n).find('b').first().text());
    if (label) info.set(label.toLowerCase(), compact($(n).find('span').first().text()));
  });
  const value = (name: string) => info.get(name) || null;
  const taxonomy = (selector: string, kind: string): Taxonomy[] => {
    const entries = $(selector)
      .toArray()
      .map((n) => {
        const source_url = sourceUrl(new URL($(n).attr('href')!, url).href);
        const match = new RegExp(`^/${kind}/([^/]+)/$`).exec(new URL(source_url).pathname);
        assert(match, 'URL taxonomy tidak dikenal.');
        return { slug: match[1]!, name: compact($(n).text()), source_url };
      });
    return [...new Map(entries.map((e) => [e.slug, e])).values()];
  };
  const synopsis = $('.series-synops').first().clone();
  synopsis.find('script,style,iframe,form,img').remove();
  const description_text = plainText(synopsis.html() ?? '') || null;
  const decimal = (selector: string) => {
    const s = $(selector).first().attr('content') ?? $(selector).first().text().trim();
    return /^\d+(?:\.\d+)?$/.test(s) ? s : null;
  };
  const count = (s: string | undefined) => (s && /^\d+$/.test(s.trim()) ? s.trim() : null);
  const publication_raw = value('published'),
    declared = value('total chapter');
  const cover = $('.series-thumb img').first();
  const coverSrc = cover.attr('data-src') || cover.attr('src');
  // Chrome Save Page As rewrites src; Open Graph preserves the original cover URL.
  const coverUrl =
    coverSrc && /^https:\/\//.test(coverSrc)
      ? coverSrc
      : $('meta[property="og:image"]').attr('content');
  const known = new Set(['country', 'published', 'author', 'total chapter', 'tags']);
  const publication = pagePublication(html, url);
  return {
    id: hash(url),
    source_url: url,
    slug: new URL(url).pathname.split('/')[2]!,
    title,
    source_post_id: count($('[data-postid]').first().attr('data-postid')),
    alternative_titles: [
      ...new Set(
        $('.series-title > span,.series-titlex > span')
          .toArray()
          .map((n) => compact($(n).text()))
          .filter((s) => s && s !== title),
      ),
    ],
    description_text,
    description_html: synopsis.html()?.trim() || null,
    author_name: value('author'),
    country_name: value('country'),
    novel_type: compact($('.series-infoz .type').first().text()) || null,
    source_status: compact($('.series-infoz .status').first().text()) || null,
    content_language: /Bahasa Indonesia/i.test($('.series-chapterlists').text()) ? 'id' : null,
    source_language: $('html').attr('lang') ?? null,
    publication_raw,
    publication_year:
      publication_raw && /^\d{4}$/.test(publication_raw) ? Number(publication_raw) : null,
    declared_chapter_count_raw: declared,
    declared_chapter_count:
      declared && /^\d+(?:\s+Chapters?)?$/i.test(declared) ? Number.parseInt(declared, 10) : null,
    rating_value: decimal('[itemprop=ratingValue]'),
    rating_min: decimal('[itemprop=worstRating]'),
    rating_max: decimal('[itemprop=bestRating]'),
    rating_count: count($('[itemprop=ratingCount]').first().text()),
    bookmark_count: count($('[data-favorites-post-count-id]').first().text()),
    cover_source_url: coverUrl ?? null,
    source_published_at: publication.source_published_at,
    source_updated_at: publication.source_updated_at,
    extra_metadata: Object.fromEntries([...info].filter(([key]) => !known.has(key))),
    genres: taxonomy('.series-genres a[href]', 'genre'),
    tags: taxonomy('.series-infolist a[href*="/tag/"]', 'tag'),
  };
}
