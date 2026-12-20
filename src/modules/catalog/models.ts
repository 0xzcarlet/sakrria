import type { ChapterRef, RawChapter } from '../novel/models.js';
export interface CatalogSourceDefinition {
  id: string;
  name: string;
  base_url: string;
}
export interface Taxonomy {
  slug: string;
  name: string;
  source_url: string;
}
export interface NovelMetadata {
  id: string;
  source_url: string;
  slug: string;
  title: string;
  source_post_id: string | null;
  alternative_titles: string[];
  description_text: string | null;
  description_html: string | null;
  author_name: string | null;
  country_name: string | null;
  novel_type: string | null;
  source_status: string | null;
  content_language: string | null;
  source_language: string | null;
  publication_raw: string | null;
  publication_year: number | null;
  declared_chapter_count_raw: string | null;
  declared_chapter_count: number | null;
  rating_value: string | null;
  rating_min: string | null;
  rating_max: string | null;
  rating_count: string | null;
  bookmark_count: string | null;
  cover_source_url: string | null;
  source_published_at: string | null;
  source_updated_at: string | null;
  extra_metadata: Record<string, string>;
  genres: Taxonomy[];
  tags: Taxonomy[];
}
export interface CatalogChapter extends ChapterRef {
  listed_published_date: string | null;
  listed_published_raw: string | null;
}
export interface CatalogSnapshot {
  source: CatalogSourceDefinition;
  novel: NovelMetadata;
  chapters: CatalogChapter[];
  orderVerified: boolean;
}
export interface ChapterPage {
  raw: RawChapter;
  title: string;
  source_published_at: string | null;
  source_updated_at: string | null;
  uploader_name: string | null;
}
export interface AssetPublication {
  provider: 'r2';
  bucket: string;
  object_key: string;
  public_url: string;
}
export interface StoredAsset {
  publication?: AssetPublication;
  id: string;
  storage_key: string;
  mime_type: 'image/webp';
  byte_size: number;
  width: number;
  height: number;
}
export interface ChapterImage {
  asset: StoredAsset;
  source_url: string;
  alt_text: string | null;
  position: number;
}
export interface StoredContent {
  title: string;
  content_html: string;
  content_text: string;
  content_hash: string;
  source_published_at: string | null;
  source_updated_at: string | null;
  uploader_name: string | null;
  source_prev_url: string | null;
  source_next_url: string | null;
  images: ChapterImage[];
}

export interface MissingChapterInventory {
  novelId: string;
  title: string;
  chapters: CatalogChapter[];
}
