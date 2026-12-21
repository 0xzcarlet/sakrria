import { load } from 'cheerio';
import type { ChapterRef, RawChapter, Evidence } from '../../novel/models.js';
import { assert } from '../../../shared/errors.js';
import { canonical } from '../../../shared/urls.js';
import { sourceUrl } from './url.js';
import { chapterRef } from '../../novel/order.js';
import { evidenceDigest } from '../../novel/evidence.js';
export function parseSeries(html: string, url: string, offset = 0) {
  const $ = load(html);
  const scope = $('.series-chapter');
  assert(
    scope.length === 1 && scope.find('ul.series-chapterlists').length > 0,
    'Daftar resmi seri tidak dikenal.',
  );
  assert(
    /chapter list|daftar (?:chapter|bab)/i.test(scope.text()),
    'Identitas daftar chapter tidak dikenal.',
  );
  // Observed live: SakuraNovel places series titles in .series-title h2.
  // Responsive copies are accepted only when they agree.
  const scopedTitles = $('.series-title h1, .series-title h2');
  const titleNodes = scopedTitles.length ? scopedTitles : $('h1');
  const titles = [
    ...new Set(
      titleNodes
        .toArray()
        .map((el) => $(el).text().replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    ),
  ];
  assert(titles.length > 0, 'Judul seri tidak ditemukan.');
  assert(titles.length === 1, 'Judul seri ambigu: heading berbeda.');
  const title = titles[0]!;
  const refs: ChapterRef[] = [];
  for (const a of scope.find('ul.series-chapterlists a[href]').toArray()) {
    const href = sourceUrl(new URL($(a).attr('href')!, url).href);
    assert(!new URL(href).pathname.startsWith('/series/'), 'Tautan daftar bukan chapter.');
    const labelNode = $(a).clone();
    labelNode.find('.date,time').remove();
    const label = labelNode.text().replace(/\s+/g, ' ').trim();
    assert(label, 'Label chapter kosong.');
    refs.push(chapterRef(href, label, offset + refs.length));
  }
  assert(refs.length > 0, 'Inventory kosong.');
  const pagination = $(
    '.series-chapter .pagination, .series-chapter .page-numbers, .series-pagination',
  );
  const nexts = $('.series-chapter a[rel="next"], .series-pagination a[rel="next"]').toArray();
  assert(nexts.length <= 1, 'Pagination ambigu.');
  const next = nexts[0] ? sourceUrl(new URL($(nexts[0]).attr('href')!, url).href) : undefined;
  if (pagination.length && !next)
    assert(
      pagination.find('.current').last().text().trim() ===
        pagination.find('a,span').last().text().trim(),
      'Akhir pagination tidak terkonfirmasi.',
    );
  assert(
    !scope.find('button.load-more,[data-load-more],.load-more').length,
    'Inventory dinamis belum terverifikasi; tidak boleh parsial.',
  );
  const author = $('[itemprop="author"]').first().text().trim() || null;
  const language = $('html').attr('lang')?.split('-')[0] ?? 'id';
  const cover =
    $('.series-thumb img').first().attr('data-src') || $('.series-thumb img').first().attr('src');
  const sourceStatus =
    $('[itemprop="creativeWorkStatus"], .series-info .status').first().text().trim() || null;
  return {
    title,
    author,
    language,
    sourceStatus,
    cover: cover ? new URL(cover, url).href : undefined,
    refs,
    next,
  };
}
const normalizedHeading = (s: string) =>
  s
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+Bahasa Indonesia$/i, '');
export function parseChapter(
  html: string,
  ref: ChapterRef,
  aliases: string[] = [],
  allowEmpty = false,
): RawChapter {
  const $ = load(html),
    title = $('h2.title-chapter'),
    content = $('#chapter-content');
  assert(
    title.length === 1 &&
      [ref.rawLabel, ...aliases].some(
        (value) => normalizedHeading(value) === normalizedHeading(title.text()),
      ),
    'Identitas judul chapter berbeda; review diperlukan.',
    3,
  );
  assert(content.length === 1, 'Kontainer chapter tidak dikenal.');
  const canonicalTag = $('link[rel="canonical"]').attr('href');
  if (canonicalTag)
    assert(
      canonical(new URL(canonicalTag, ref.url).href) === ref.url,
      'Canonical halaman berbeda.',
      3,
    );
  assert(
    !$(
      '.page-links,.chapter-pagination,[data-truncated="true"],[data-preview="true"],.locked,.preview-only',
    ).length,
    'Chapter terpotong/preview/locked atau pagination belum terverifikasi.',
  );
  const text = content.text().trim();
  assert(
    (allowEmpty || text) &&
      !/^(?:error|not found|access denied|chapter (?:locked|not found)|preview)\b/i.test(text),
    'Chapter kosong/error/preview.',
  );
  const nav = (rel: string) => {
    const urls = [
      ...new Set(
        $(`a[rel="${rel}"]`)
          .toArray()
          .map((a) => sourceUrl(new URL($(a).attr('href')!, ref.url).href)),
      ),
    ];
    assert(urls.length <= 1, 'Navigasi chapter ambigu.', 3);
    return urls[0];
  };
  return { html: content.html()!, next: nav('next'), prev: nav('prev') };
}
const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
export function parseEvidence(html: string, ref: ChapterRef, fingerprint: string): Evidence {
  const $ = load(html);
  const title = $('h2.title-chapter'),
    content = $('#chapter-content');
  assert(
    title.length === 1 && title.text().trim() && content.length === 1,
    'Heading/kontainer chapter tidak dikenal.',
  );
  assert(
    !$(
      '.page-links,.chapter-pagination,[data-truncated="true"],[data-preview="true"],.locked,.preview-only',
    ).length,
    'Preview/lock/pagination chapter belum terverifikasi.',
  );
  const text = content.text().trim();
  assert(
    text && !/^(error|not found|access denied|chapter locked|preview)\b/i.test(text),
    'Konten chapter kosong/error.',
  );
  const canonicalUrl = canonical(
    new URL($('link[rel="canonical"]').attr('href') ?? ref.url, ref.url).href,
  );
  assert(canonicalUrl === ref.url, 'Canonical chapter berbeda dari inventory.', 3);
  const nav = (rel: string) => {
    const urls = [
      ...new Set(
        $(`a[rel="${rel}"]`)
          .toArray()
          .map((a) => canonical(new URL($(a).attr('href')!, ref.url).href)),
      ),
    ];
    assert(urls.length <= 1, 'Link navigasi chapter bertentangan.', 3);
    return urls[0];
  };
  const heading = normalize(title.text());
  const e: Omit<Evidence, 'digest'> = {
    version: 1,
    inventoryFingerprint: fingerprint,
    chapterId: ref.id,
    url: ref.url,
    canonicalUrl,
    heading,
    inspectedAt: new Date().toISOString(),
    paragraphs: content.find('p').length,
    characters: text.length,
    images: content.find('img').length,
    ...(nav('next') ? { next: nav('next') } : {}),
    ...(nav('prev') ? { prev: nav('prev') } : {}),
  };
  return { ...e, digest: evidenceDigest(e) };
}
