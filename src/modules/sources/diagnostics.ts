import { load } from 'cheerio';
import { join } from 'node:path';
import { atomicJson } from '../../shared/filesystem.js';
import { hash } from '../../shared/hash.js';

function compact(value: string) {
  return value.replace(/\b[A-Za-z0-9_+/=-]{40,}\b/g, '[redacted]').slice(0, 180);
}
export function pageDiagnostics(
  html: string,
  url: string,
  stage: 'series' | 'chapter',
  reason: string,
) {
  const $ = load(html);
  const parsed = new URL(url);
  const counts = Object.fromEntries(
    [
      'h1',
      'h2.title-chapter',
      '.series-chapter',
      'ul.series-chapterlists',
      '.series-chapter ul.series-chapterlists a[href]',
      '#chapter-content',
      '.pagination',
      '.page-links',
      '.series-pagination',
      'button.load-more',
      '[data-load-more]',
      '#challenge-form',
      '.cf-turnstile',
    ].map((selector) => [selector, $(selector).length]),
  );
  const headings = $('h1,h2,h3')
    .toArray()
    .filter((el) => !$(el).closest('#chapter-content,script,style,form').length)
    .slice(0, 30)
    .map((el) => ({
      tag: el.tagName,
      id: compact($(el).attr('id') ?? ''),
      class: compact($(el).attr('class') ?? ''),
      text: $(el).text().trim().slice(0, 200),
    }));
  const links = $('ul.series-chapterlists a[href]').toArray();
  const sampleLinks = [...links.slice(0, 2), ...links.slice(-2)].map((el) => {
    let path: string | null = null;
    try {
      const u = new URL($(el).attr('href')!, url);
      path = u.origin + u.pathname;
    } catch {}
    return { label: $(el).text().trim().slice(0, 160), path };
  });
  const structure = $('body *')
    .toArray()
    .filter((el) => !$(el).closest('script,style,noscript,form,#chapter-content').length)
    .slice(0, 500)
    .map((el) => ({
      tag: el.tagName,
      id: compact($(el).attr('id') ?? ''),
      class: compact($(el).attr('class') ?? ''),
    }));
  return {
    version: 1,
    capturedAt: new Date().toISOString(),
    stage,
    url: parsed.origin + parsed.pathname,
    reason,
    documentTitle: $('title').text().slice(0, 240),
    counts,
    headings,
    sampleLinks,
    structure,
    structureTruncated: $('body *').length > 500,
    chapter: {
      paragraphs: $('#chapter-content p').length,
      images: $('#chapter-content img').length,
      textCharacters: $('#chapter-content').text().trim().length,
    },
    omitted: [
      'chapter narrative',
      'script bodies',
      'forms',
      'cookies',
      'URL query strings',
      'arbitrary attribute values',
    ],
  };
}
export async function savePageDiagnostics(
  root: string,
  html: string,
  url: string,
  stage: 'series' | 'chapter',
  reason: string,
) {
  const path = join(root, 'diagnostics', `${stage}-${hash(url).slice(0, 16)}.json`);
  await atomicJson(path, pageDiagnostics(html, url, stage, reason));
  return path;
}
