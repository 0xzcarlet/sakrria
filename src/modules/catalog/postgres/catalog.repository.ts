import type { Pool, PoolClient } from 'pg';
import type { CatalogRepository } from '../ports.js';
import type {
  CatalogSnapshot,
  CatalogChapter,
  StoredContent,
  StoredAsset,
  Taxonomy,
  MissingChapterInventory,
} from '../models.js';
import { assert } from '../../../shared/errors.js';
import type { CatalogSyncState } from '../sync-state.js';
import type { JobLease } from '../queue.js';
import { guardJob, guardStandalone } from './job-guard.js';
import { transaction } from './database.js';
import { savePublication } from './asset-publications.repository.js';
const novelColumns = [
  'id',
  'source_id',
  'source_url',
  'slug',
  'source_post_id',
  'title',
  'alternative_titles',
  'description_text',
  'description_html',
  'author_name',
  'country_name',
  'novel_type',
  'source_status',
  'content_language',
  'source_language',
  'publication_raw',
  'publication_year',
  'declared_chapter_count_raw',
  'declared_chapter_count',
  'rating_value',
  'rating_min',
  'rating_max',
  'rating_count',
  'bookmark_count',
  'cover_source_url',
  'source_published_at',
  'source_updated_at',
  'extra_metadata',
] as const;
const assetColumns = ['id', 'storage_key', 'mime_type', 'byte_size', 'width', 'height'] as const;
const chapterColumns = [
  'id',
  'novel_id',
  'source_url',
  'raw_label',
  'raw_index',
  'number_candidates',
  'kind',
  'sequence_index',
  'listed_published_date',
  'listed_published_raw',
] as const;
/** All identifiers originate in static column lists; all scraped values are parameters. */
async function upsert(
  client: PoolClient,
  table: 'sources' | 'novels' | 'chapters' | 'assets' | 'genres' | 'tags',
  columns: readonly string[],
  data: Record<string, unknown>,
  keys: readonly string[] = ['id'],
) {
  const mutable = columns.filter((c) => !keys.includes(c));
  const values = columns.map((c) =>
    c === 'extra_metadata' ? JSON.stringify(data[c]) : (data[c] ?? null),
  );
  const different = `(${mutable.map((c) => `${table}.${c}`).join(',')}) IS DISTINCT FROM (${mutable.map((c) => `EXCLUDED.${c}`).join(',')})`;
  const update =
    table === 'assets'
      ? 'DO NOTHING'
      : `DO UPDATE SET ${mutable.map((c) => `${c}=EXCLUDED.${c}`).join(',')},updated_at=CASE WHEN ${different} THEN now() ELSE ${table}.updated_at END`;
  // Assets have both a primary key and a unique storage path. Arbitrate both
  // indexes when several workers insert the same immutable cover concurrently.
  const conflictTarget = table === 'assets' ? '' : `(${keys.join(',')})`;
  await client.query(
    `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map((_, i) => `$${i + 1}`).join(',')}) ON CONFLICT${conflictTarget} ${update}`,
    values,
  );
  if (table === 'assets') {
    const matching = await client.query(
      'SELECT id FROM assets WHERE id=$1 AND storage_key=$2 AND mime_type=$3 AND byte_size=$4 AND width=$5 AND height=$6',
      values,
    );
    assert(matching.rowCount, 'Metadata aset tidak sesuai dengan aset yang sudah tersimpan.', 3);
  }
}
export class PostgresCatalogRepository implements CatalogRepository {
  constructor(
    private readonly pool: Pool,
    private readonly lease?: JobLease,
  ) {}
  private async guard(client: PoolClient, sourceId: string, url: string) {
    if (this.lease) {
      await guardJob(client, this.lease);
      assert(url === this.lease.url, 'Job tidak memiliki novel ini.', 3);
    } else await guardStandalone(client, sourceId);
  }
  async missingSeries(
    sourceId: string,
  ): Promise<{ url: string; title: string; pending: number }[]> {
    const result = await this.pool.query(
      `SELECT n.source_url AS url,n.title,count(*)::integer AS pending
       FROM novels n JOIN chapters c ON c.novel_id=n.id
       WHERE n.source_id=$1 AND c.content_status<>'failed' AND (c.content_status<>'complete'
         OR NULLIF(btrim(c.content_html),'') IS NULL OR NULLIF(btrim(c.content_text),'') IS NULL)
       GROUP BY n.id ORDER BY n.title,n.id`,
      [sourceId],
    );
    return result.rows;
  }
  async missingChapters(url: string): Promise<MissingChapterInventory> {
    const novel = (await this.pool.query('SELECT id,title FROM novels WHERE source_url=$1', [url]))
      .rows[0];
    assert(novel, 'Novel belum terdaftar.', 3);
    const chapters = await this.pool.query(
      `SELECT id,source_url AS url,raw_label AS "rawLabel",raw_index AS "rawIndex",
       number_candidates AS "numberCandidates",kind,sequence_index AS "sequenceIndex",
       listed_published_date::text,listed_published_raw FROM chapters
       WHERE novel_id=$1 AND content_status<>'failed' AND (content_status<>'complete'
         OR NULLIF(btrim(content_html),'') IS NULL OR NULLIF(btrim(content_text),'') IS NULL)
       ORDER BY sequence_index NULLS LAST,raw_index,id`,
      [novel.id],
    );
    return { novelId: novel.id, title: novel.title, chapters: chapters.rows };
  }
  async getSyncState(novelId: string): Promise<CatalogSyncState | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const novel = (
        await client.query(
          'SELECT cover_source_url,cover_asset_id,metadata_scraped_at FROM novels WHERE id=$1',
          [novelId],
        )
      ).rows[0];
      if (!novel) {
        await client.query('COMMIT');
        return null;
      }
      const chapters = (
        await client.query(
          `SELECT id,source_url AS url,raw_label AS "rawLabel",listed_published_date::text AS "listedDate",content_status='complete' AS complete,(last_error IS NOT NULL AND content_status<>'failed') AS "retryRequired",content_status='failed' AS "terminalFailure",last_seen_at=$2 AS current FROM chapters WHERE novel_id=$1`,
          [novelId, novel.metadata_scraped_at],
        )
      ).rows;
      const asset = novel.cover_asset_id
        ? (
            await client.query(
              "SELECT a.id,a.storage_key,a.mime_type,a.byte_size,a.width,a.height,CASE WHEN p.asset_id IS NULL THEN NULL ELSE jsonb_build_object('provider',p.provider,'bucket',p.bucket,'object_key',p.object_key,'public_url',p.public_url) END AS publication FROM assets a LEFT JOIN asset_publications p ON p.asset_id=a.id WHERE a.id=$1",
              [novel.cover_asset_id],
            )
          ).rows[0]
        : null;
      await client.query('COMMIT');
      return {
        chapters,
        coverSourceUrl: novel.cover_source_url,
        cover: asset ? { ...asset, byte_size: Number(asset.byte_size) } : null,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  async saveInventory(snapshot: CatalogSnapshot, cover: StoredAsset | null) {
    await transaction(this.pool, async (client) => {
      const { novel, chapters, source } = snapshot;
      await this.guard(client, source.id, novel.source_url);
      const existingSource = await client.query('SELECT base_url FROM sources WHERE id=$1', [
        source.id,
      ]);
      assert(
        !existingSource.rowCount || existingSource.rows[0].base_url === source.base_url,
        'ID sumber sudah terdaftar untuk situs berbeda.',
        3,
      );
      if (!this.lease) await upsert(client, 'sources', ['id', 'name', 'base_url'], { ...source });
      else assert(existingSource.rowCount, 'Sumber job belum terdaftar.');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),2)', [novel.id]);
      if (cover) {
        await upsert(client, 'assets', assetColumns, { ...cover });
        await savePublication(client, cover);
      }
      await upsert(client, 'novels', novelColumns, { ...novel, source_id: source.id });
      await client.query(
        'UPDATE novels SET last_seen_at=now(),metadata_scraped_at=now(),updated_at=CASE WHEN (order_status,cover_asset_id,inventory_complete) IS DISTINCT FROM ($2::varchar,$3::varchar,true) THEN now() ELSE updated_at END,inventory_complete=true,order_status=$2::varchar,cover_asset_id=CASE WHEN cover_source_url IS NULL THEN NULL ELSE $3::varchar END WHERE id=$1',
        [novel.id, snapshot.orderVerified ? 'verified' : 'needs_review', cover?.id ?? null],
      );
      // Defer uniqueness until the whole inventory has been reordered.
      await client.query(
        'UPDATE chapters SET sequence_index=NULL,updated_at=now() WHERE novel_id=$1 AND sequence_index IS NOT NULL AND NOT(id=ANY($2::varchar[]))',
        [novel.id, chapters.map((c) => c.id)],
      );
      const owners = await client.query(
        'SELECT id FROM chapters WHERE id=ANY($1::varchar[]) AND novel_id<>$2 LIMIT 1',
        [chapters.map((c) => c.id), novel.id],
      );
      assert(!owners.rowCount, 'Chapter terdaftar pada novel berbeda; perlu review.', 3);
      const records = chapters.map((ref) => ({
        id: ref.id,
        novel_id: novel.id,
        source_url: ref.url,
        raw_label: ref.rawLabel,
        raw_index: ref.rawIndex,
        number_candidates: ref.numberCandidates,
        kind: ref.kind,
        sequence_index: snapshot.orderVerified ? ref.sequenceIndex : null,
        listed_published_date: ref.listed_published_date,
        listed_published_raw: ref.listed_published_raw,
      }));
      const mutable = chapterColumns.filter((c) => c !== 'id');
      const declarations =
        'id varchar,novel_id varchar,source_url varchar,raw_label varchar,raw_index integer,number_candidates varchar[],kind varchar,sequence_index integer,listed_published_date date,listed_published_raw varchar';
      await client.query(
        `INSERT INTO chapters(${chapterColumns.join(',')}) SELECT ${chapterColumns.join(',')} FROM jsonb_to_recordset($1::jsonb) AS records(${declarations}) ON CONFLICT(id) DO UPDATE SET ${mutable.map((c) => `${c}=EXCLUDED.${c}`).join(',')},last_seen_at=now(),last_error=CASE WHEN chapters.content_status='complete' AND (chapters.raw_label,chapters.listed_published_date) IS DISTINCT FROM (EXCLUDED.raw_label,EXCLUDED.listed_published_date) THEN 'Metadata chapter berubah; pengambilan ulang diperlukan.' ELSE chapters.last_error END,updated_at=CASE WHEN (${mutable.map((c) => `chapters.${c}`).join(',')}) IS DISTINCT FROM (${mutable.map((c) => `EXCLUDED.${c}`).join(',')}) THEN now() ELSE chapters.updated_at END`,
        [JSON.stringify(records)],
      );
      for (const [table, relation, column, entries] of [
        ['genres', 'novel_genres', 'genre_slug', novel.genres],
        ['tags', 'novel_tags', 'tag_slug', novel.tags],
      ] as const) {
        await client.query(`DELETE FROM ${relation} WHERE novel_id=$1`, [novel.id]);
        for (const entry of [...(entries as Taxonomy[])].sort((a, b) =>
          a.slug.localeCompare(b.slug),
        )) {
          await upsert(
            client,
            table,
            ['source_id', 'slug', 'name', 'source_url'],
            { ...entry, source_id: source.id },
            ['source_id', 'slug'],
          );
          await client.query(
            `INSERT INTO ${relation}(novel_id,source_id,${column}) VALUES($1,$2,$3)`,
            [novel.id, source.id, entry.slug],
          );
        }
      }
    });
  }
  async hasContent(id: string) {
    const result = await this.pool.query(
      "SELECT 1 FROM chapters WHERE id=$1 AND content_status='complete'",
      [id],
    );
    return !!result.rowCount;
  }
  async saveContent(novelId: string, ref: CatalogChapter, content: StoredContent) {
    await transaction(this.pool, async (client) => {
      const novel = (
        await client.query('SELECT source_id,source_url FROM novels WHERE id=$1', [novelId])
      ).rows[0];
      assert(novel, 'Novel belum terdaftar.');
      await this.guard(client, novel.source_id, novel.source_url);
      const owner = await client.query(
        'SELECT id FROM chapters WHERE id=$1 AND novel_id=$2 FOR UPDATE',
        [ref.id, novelId],
      );
      assert(owner.rowCount, 'Chapter belum terdaftar pada inventory novel ini.', 3);
      for (const image of content.images)
        await upsert(client, 'assets', assetColumns, { ...image.asset });
      const columns = [
        'title',
        'content_html',
        'content_text',
        'content_hash',
        'source_published_at',
        'source_updated_at',
        'uploader_name',
        'source_prev_url',
        'source_next_url',
      ] as const;
      const values = columns.map((c) => content[c]);
      const types = [
        'varchar',
        'text',
        'text',
        'varchar',
        'timestamptz',
        'timestamptz',
        'varchar',
        'varchar',
        'varchar',
      ];
      const parameters = columns.map((_, i) => `$${i + 2}::${types[i]}`);
      await client.query(
        `UPDATE chapters SET ${columns.map((c, i) => `${c}=${parameters[i]}`).join(',')},updated_at=CASE WHEN (${columns.join(',')}) IS DISTINCT FROM (${parameters.join(',')}) THEN now() ELSE updated_at END,content_status='complete',content_scraped_at=now(),last_attempt_at=now(),last_error=NULL WHERE id=$1`,
        [ref.id, ...values],
      );
      await client.query('DELETE FROM chapter_assets WHERE chapter_id=$1', [ref.id]);
      for (const image of content.images)
        await client.query(
          'INSERT INTO chapter_assets(chapter_id,position,asset_id,source_url,alt_text) VALUES($1,$2,$3,$4,$5)',
          [ref.id, image.position, image.asset.id, image.source_url, image.alt_text],
        );
    });
  }
  async recordFailure(id: string, message: string, terminal = false) {
    await transaction(this.pool, async (client) => {
      const novel = (
        await client.query(
          'SELECT n.source_id,n.source_url FROM chapters c JOIN novels n ON c.novel_id=n.id WHERE c.id=$1',
          [id],
        )
      ).rows[0];
      assert(novel, 'Chapter belum terdaftar.');
      await this.guard(client, novel.source_id, novel.source_url);
      if (terminal) {
        await client.query(
          "UPDATE chapters SET content_status='failed',content_html=NULL,content_text=NULL,content_hash=NULL,content_scraped_at=NULL,last_attempt_at=now(),last_error=$2,updated_at=now() WHERE id=$1",
          [id, [...message].slice(0, 1024).join('')],
        );
        await client.query('DELETE FROM chapter_assets WHERE chapter_id=$1', [id]);
      } else {
        await client.query('UPDATE chapters SET last_attempt_at=now(),last_error=$2 WHERE id=$1', [
          id,
          [...message].slice(0, 1024).join(''),
        ]);
      }
    });
  }
}
