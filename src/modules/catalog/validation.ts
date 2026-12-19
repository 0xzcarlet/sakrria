import { assert } from '../../shared/errors.js';
import type { CatalogSnapshot, StoredContent, StoredAsset } from './models.js';
const limits: Record<string, number> = {
  id: 64,
  source_id: 63,
  novel_id: 64,
  source_url: 2048,
  slug: 255,
  title: 512,
  raw_label: 1024,
  author_name: 512,
  country_name: 100,
  novel_type: 32,
  source_status: 64,
  content_language: 63,
  source_language: 63,
  publication_raw: 255,
  declared_chapter_count_raw: 100,
  cover_source_url: 2048,
  listed_published_raw: 100,
  uploader_name: 255,
  source_prev_url: 2048,
  source_next_url: 2048,
  storage_key: 255,
  mime_type: 32,
  alt_text: 1024,
};
export function validateFields(data: object) {
  for (const [field, value] of Object.entries(data)) {
    if (typeof value === 'string' && limits[field])
      assert(
        [...value].length <= limits[field]!,
        `Field ${field} melebihi batas ${limits[field]} karakter.`,
        2,
      );
  }
}
export function validateSnapshot(snapshot: CatalogSnapshot) {
  const { source } = snapshot;
  assert(/^[a-z][a-z0-9_-]{0,62}$/.test(source.id), 'ID sumber tidak valid.');
  assert(source.name.trim() && [...source.name].length <= 100, 'Nama sumber tidak valid.');
  const base = new URL(source.base_url);
  assert(
    base.protocol === 'https:' &&
      !base.username &&
      !base.password &&
      !base.port &&
      source.base_url === `${base.origin}/`,
    'Base URL sumber harus origin HTTPS canonical.',
  );
  validateFields({ source_url: source.base_url });
  for (const url of [
    snapshot.novel.source_url,
    ...snapshot.chapters.map((c) => c.url),
    ...snapshot.novel.genres.map((g) => g.source_url),
    ...snapshot.novel.tags.map((t) => t.source_url),
  ]) {
    assert(new URL(url).origin === base.origin, 'URL data berbeda dari situs sumber.', 3);
  }
  validateFields(snapshot.novel);
  for (const title of snapshot.novel.alternative_titles)
    assert([...title].length <= 512, 'Judul alternatif terlalu panjang.');
  for (const ref of snapshot.chapters) {
    validateFields({ ...ref, source_url: ref.url, raw_label: ref.rawLabel });
    for (const candidate of ref.numberCandidates)
      assert(candidate.length <= 64, 'Kandidat nomor terlalu panjang.');
  }
  for (const taxonomy of [...snapshot.novel.genres, ...snapshot.novel.tags]) {
    validateFields(taxonomy);
    assert([...taxonomy.name].length <= 255, 'Nama taxonomy terlalu panjang.');
  }
}
export function validateStoredContent(content: StoredContent) {
  validateFields(content);
  for (const image of content.images) {
    validateFields(image);
    validateAsset(image.asset);
  }
}
export function validateAsset(asset: StoredAsset) {
  validateFields(asset);
  assert(
    asset.storage_key === `assets/${asset.id}.webp` && /^[a-f0-9]{64}$/.test(asset.id),
    'Identitas aset tidak valid.',
  );
}
