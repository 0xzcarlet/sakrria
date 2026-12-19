import { load } from 'cheerio';
import { sourceUrl } from './url.js';
import { assert } from '../../../shared/errors.js';
export function parseCatalogList(html: string, url: string) {
  const $ = load(html);
  $('header,footer,aside,.sidebar').remove();
  const navigation = $('.novellist > .novellist-nav');
  assert(navigation.length === 1, 'Daftar novel tidak ditemukan; struktur katalog belum dikenal.');
  // The alphabet menu and letter blocks are siblings, not nested inside .novellist.
  const scope = navigation.parent().parent();
  const blocks = scope.children('.novellist-blc');
  assert(
    blocks.length && /novel list/i.test(scope.children('h1,h2').text()),
    'Daftar novel tidak ditemukan; struktur katalog belum dikenal.',
  );
  for (const anchor of navigation.find('a[href]').toArray()) {
    const target = new URL($(anchor).attr('href')!, url);
    assert(
      target.hash && sourceUrl(target.href) === sourceUrl(url),
      'Navigasi alfabet bukan anchor lokal; struktur katalog perlu diperiksa.',
    );
  }
  const entries = blocks.find('ul > li > a.series[href]');
  assert(
    entries.length && entries.length === blocks.find('ul > li').length,
    'Entri daftar novel tidak lengkap atau strukturnya berubah.',
  );
  const links: string[] = [];
  const seen = new Set<string>();
  for (const anchor of entries.toArray()) {
    assert($(anchor).text().trim(), 'Judul pada daftar novel kosong.');
    const href = sourceUrl(new URL($(anchor).attr('href')!, url).href, true);
    if (!seen.has(href)) {
      seen.add(href);
      links.push(href);
    }
  }
  const explicit = scope.find('a[rel=next],.pagination a.next,.page-numbers.next').toArray();
  const urls = [...new Set(explicit.map((n) => sourceUrl(new URL($(n).attr('href')!, url).href)))];
  assert(urls.length <= 1, 'Pagination katalog ambigu.');
  const next = urls[0] ?? null;
  const pagination = scope
    .find('.pagination,.page-numbers')
    .filter((_, n) => $(n).is('div,nav,ul'));
  if (!next && pagination.length) {
    const current = pagination.find('.current').last().text().trim();
    const last = pagination.find('a,span').last().text().trim();
    assert(current && current === last, 'Akhir katalog belum terkonfirmasi.');
  }
  assert(
    !scope.find('[data-load-more],button.load-more,.load-more').length,
    'Katalog dinamis belum didukung; tidak menganggap daftar parsial lengkap.',
  );
  if (next) {
    const start = new URL(url).pathname.replace(/page\/\d+\/$/, '');
    const target = new URL(next).pathname;
    assert(
      target === start || target.startsWith(`${start}page/`),
      'Pagination keluar dari katalog.',
    );
  }
  return { links, next };
}
