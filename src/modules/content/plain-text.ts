import { load } from 'cheerio';
/** Preserve block boundaries when deriving readable text from a content fragment. */
export function plainText(html: string) {
  const $ = load(html, {}, false);
  $('br').replaceWith('\n');
  $('p,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figcaption').append('\n\n');
  return $.root()
    .text()
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
