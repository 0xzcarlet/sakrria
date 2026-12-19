import { readFile, realpath } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { load } from 'cheerio';
import type { BrowserSession } from '../browser/ports.js';
import { assert } from '../../shared/errors.js';
import { sourceUrl } from './sakuranovel/url.js';
/** Explicitly supplied saved pages only. Never executes embedded scripts or makes network requests. */
export class SavedPagesBrowser implements BrowserSession {
  readonly pages = new Map<string, string>();
  private files = new Map<string, string>();
  static async openFiles(paths: string[]) {
    const browser = new SavedPagesBrowser();
    for (const path of paths) {
      const file = await realpath(resolve(path)),
        root = dirname(file),
        html = await readFile(file, 'utf8'),
        $ = load(html);
      const canonical = $('link[rel=canonical]').attr('href');
      assert(canonical, 'HTML simpanan tidak memiliki canonical.');
      const url = sourceUrl(canonical);
      assert(!browser.pages.has(url), 'HTML duplikat untuk canonical yang sama.');
      $('#chapter-content img,#chapter-content picture').remove();
      const og = $('meta[property="og:image"]').attr('content');
      for (const image of $('.series-thumb img').toArray()) {
        const node = $(image),
          src = node.attr('src');
        if (!src) continue;
        if (/^https:\/\//.test(src)) continue;
        const absolute = await realpath(resolve(root, decodeURIComponent(src)));
        const rel = relative(root, absolute);
        assert(
          rel && !rel.startsWith('..') && !isAbsolute(rel),
          'File gambar keluar direktori HTML.',
        );
        const original =
          node.attr('data-src') ||
          node.attr('data-original') ||
          (node.closest('.series-thumb').length ? og : undefined);
        assert(
          original && /^https:\/\//.test(original),
          'URL asli ilustrasi simpanan tidak tersedia; gunakan scraping browser untuk chapter ini.',
        );
        node.attr('src', original);
        node.removeAttr('data-src');
        browser.files.set(original, absolute);
      }
      browser.pages.set(url, $.html());
    }
    return browser;
  }
  async open() {}
  async close() {}
  async navigate(url: string, ready: (html: string) => boolean) {
    const html = this.pages.get(url);
    assert(html, 'Halaman belum disertakan pada import lokal.');
    assert(ready(html), 'HTML lokal tidak cocok dengan parser.');
    return html;
  }
  async asset(url: string) {
    const file = this.files.get(url);
    assert(file, 'File aset tidak disertakan pada HTML lokal.');
    return readFile(file);
  }
}
