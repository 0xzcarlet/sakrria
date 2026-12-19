import { load } from 'cheerio';
import { XMLValidator } from 'fast-xml-parser';
import type { Asset } from '../novel/models.js';
import type { ContentAssets } from './ports.js';
import { assert } from '../../shared/errors.js';
import { xml } from '../../shared/xml.js';
import { hash } from '../../shared/hash.js';
const allowed = new Set(
  'p div span br hr blockquote em strong b i u s sub sup h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre code ruby rt rp img a figure figcaption'.split(
    ' ',
  ),
);
const dropped = new Set(
  'script style iframe form input button nav header footer aside noscript object embed video audio svg math template'.split(
    ' ',
  ),
);
export async function sanitize(
  html: string,
  base: string,
  manager: ContentAssets,
  imageFormat: 'png' | 'webp' = 'png',
): Promise<{ content: string; assets: Asset[] }> {
  const $ = load(html, {}, false),
    assets: Asset[] = [];
  const render = async (node: any): Promise<string> => {
    if (node.type === 'text') return xml(node.data);
    if (node.type === 'comment' || !node.name) return '';
    const tag = node.name.toLowerCase();
    if (
      dropped.has(tag) ||
      /(?:^|\s)(?:ads?|advertisement|navigation|comments?|widget)(?:\s|$)/i.test(
        node.attribs?.class ?? '',
      )
    )
      return '';
    if (tag === 'img') {
      const src = node.attribs['data-src'] || node.attribs.src;
      assert(src, 'Ilustrasi tanpa sumber.');
      const asset = await manager.add(new URL(src, base).href, {
        altText: node.attribs.alt ?? null,
      });
      assets.push(asset);
      return `<img src="${asset.path}" alt="${xml(node.attribs.alt ?? 'Ilustrasi')}" />`;
    }
    let body = '';
    for (const child of node.children ?? []) body += await render(child);
    if (!allowed.has(tag)) return body;
    if (['br', 'hr'].includes(tag)) return `<${tag} />`;
    // Strip links and IDs from source text: their remote/fragment destinations are not portable.
    return tag === 'a' ? `<span>${body}</span>` : `<${tag}>${body}</${tag}>`;
  };
  let content = '';
  for (const n of $.root().contents().toArray()) content += await render(n);
  validateContent(content, imageFormat);
  return { content, assets: [...new Map(assets.map((a) => [a.path, a])).values()] };
}
export function validateContent(content: string, imageFormat: 'png' | 'webp' = 'png') {
  assert(typeof content === 'string' && content.trim(), 'Chapter kosong.', 5);
  assert(
    XMLValidator.validate(`<root>${content}</root>`) === true,
    'XHTML chapter tidak valid.',
    5,
  );
  const $ = load(content, {}, false),
    text = $.root().text().trim();
  assert(text.length > 0, 'Chapter tanpa teks.', 5);
  assert(
    !/^(?:access denied|forbidden|not found|failed to download|just a moment|checking your browser|chapter locked|preview only)\b/i.test(
      text,
    ),
    'Konten berupa error/preview.',
    5,
  );
  assert(
    !/\[\s*(?:truncated|konten terpotong|preview only)\s*\]/i.test(text),
    'Konten terpotong.',
    5,
  );
  for (const n of $('*').toArray()) {
    if (!('tagName' in n)) continue;
    assert(
      allowed.has(n.tagName) && !dropped.has(n.tagName) && n.tagName !== 'a',
      'Tag cache tidak aman.',
      5,
    );
    for (const [key, value] of Object.entries(n.attribs))
      assert(
        n.tagName === 'img' &&
          ['src', 'alt'].includes(key) &&
          (key !== 'src' || new RegExp(`^assets/[a-f0-9]{64}\\.${imageFormat}$`).test(value)),
        'Atribut cache tidak aman.',
        5,
      );
  }
}
export const contentHash = (content: string, assets: Asset[]) =>
  hash(JSON.stringify([content, assets.map((a) => [a.path, a.mime, a.digest])]));
