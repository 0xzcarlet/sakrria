import test from 'node:test';
import a from 'node:assert/strict';
import { Pool } from 'pg';
import { hash } from '../src/shared/hash.js';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { frame, FrameDecoder } from '../src/modules/browser/extension/protocol.js';
import { bridgePath } from '../src/modules/browser/extension/transport.js';
import { join } from 'node:path';
import { migrate, requireSchema } from '../src/modules/catalog/postgres/migrate.js';
import { PostgresCatalogRepository } from '../src/modules/catalog/postgres/catalog.repository.js';
import { SavedPagesBrowser } from '../src/modules/sources/saved-pages.browser.js';
import { SakuraCatalogSource } from '../src/modules/sources/sakuranovel/catalog.source.js';
import { PageParseError } from '../src/modules/sources/errors.js';
import { CatalogSyncService } from '../src/modules/catalog/sync.service.js';
import { WebpAssets } from '../src/modules/catalog/webp-assets.js';
import { temp } from './helpers.js';
import { publishExistingCovers } from '../src/app/publish-covers.js';
import { R2Publisher, type R2ObjectInfo } from '../src/modules/storage/r2/publisher.js';
const url = 'https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/';
const chapter = 'https://sakuranovel.id/fabre-in-sichuans-tang-family-chapter-43-bahasa-indonesia/';
test(
  'real PostgreSQL migrations, fixture import, upsert, constraints, rollback, order and CLI resume',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const schema = 'catalog_test_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${schema} -c timezone=UTC`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await migrate(pool);
    await migrate(pool);
    await requireSchema(pool);
    a.equal((await pool.query('SELECT count(*)::int AS n FROM catalog_migrations')).rows[0].n, 5);
    const root = await temp(t);
    const browser = await SavedPagesBrowser.openFiles([
      'examples/page title novel.html',
      'examples/page detail novel.html',
    ]);
    const source = new SakuraCatalogSource(browser),
      repo = new PostgresCatalogRepository(pool),
      service = new CatalogSyncService(
        repo,
        source,
        new WebpAssets(root, (u) => source.asset(u)),
        () => {},
      );
    const snapshot = await source.discover(url),
      chapterRef = snapshot.chapters.find((c) => c.url === chapter)!;
    const result = await service.sync(url, { chapterUrls: new Set([chapter]) });
    a.equal(result.saved, 1);
    const stats = async () =>
      (
        await pool.query(
          "SELECT (SELECT count(*)::int FROM novels) novels,(SELECT count(*)::int FROM chapters) chapters,(SELECT count(*)::int FROM chapters WHERE content_status='complete') complete,(SELECT count(*)::int FROM novel_genres) genres,(SELECT count(*)::int FROM novel_tags) tags",
        )
      ).rows[0];
    a.deepEqual(await stats(), { novels: 1, chapters: 46, complete: 1, genres: 5, tags: 17 });
    const missingSeries = await repo.missingSeries('sakuranovel');
    a.equal(missingSeries.length, 1);
    a.equal(missingSeries[0]!.url, url);
    a.equal(missingSeries[0]!.pending, 45);
    a.deepEqual(await repo.missingSeries('other-source'), []);
    const missing = await repo.missingChapters(url);
    a.equal(missing.novelId, snapshot.novel.id);
    a.equal(missing.title, snapshot.novel.title);
    a.equal(missing.chapters.length, 45);
    a.ok(missing.chapters.every((c) => c.id !== chapterRef.id));
    a.ok(missing.chapters.every((c) => c.url && c.rawLabel && c.rawIndex >= 0));

    const novel = (
      await pool.query(
        'SELECT author_name,publication_year,declared_chapter_count,declared_chapter_count_raw,cover_asset_id FROM novels',
      )
    ).rows[0];
    a.equal(novel.author_name, '에르훗');
    a.equal(novel.publication_year, 2023);
    a.equal(novel.declared_chapter_count, null);
    a.equal(novel.declared_chapter_count_raw, '? Chapter');
    a.ok(novel.cover_asset_id);
    // Backfill the existing verified local cover, then read it exactly as the backend will.
    const objects = new Map<string, R2ObjectInfo>();
    let uploads = 0;
    const r2 = new R2Publisher(
      {
        mode: 'r2',
        accountId: 'a'.repeat(32),
        accessKeyId: 'test',
        secretAccessKey: 'test',
        bucket: 'novel-covers',
        prefix: 'covers',
        publicBaseUrl: 'https://images.example.com',
      },
      {
        head: async (key) => objects.get(key) ?? null,
        put: async (key, bytes, asset) => {
          uploads++;
          objects.set(key, { length: bytes.length, type: asset.mime_type, hash: asset.id });
        },
        close: () => {},
      },
    );
    const abort = new AbortController();
    a.deepEqual(await publishExistingCovers(pool, root, r2, () => {}, abort.signal), {
      processed: 1,
      missing: 0,
    });
    const published = (
      await pool.query(
        'SELECT novel_id,asset_id,cover_url,provider,bucket,object_key,width,height FROM catalog_novel_covers WHERE novel_id=$1',
        [snapshot.novel.id],
      )
    ).rows[0];
    a.equal(published.cover_url, `https://images.example.com/covers/${novel.cover_asset_id}.webp`);
    a.equal(published.provider, 'r2');
    a.equal(published.bucket, 'novel-covers');
    a.ok(published.width > 0 && published.height > 0);
    a.deepEqual(await publishExistingCovers(pool, root, r2, () => {}, abort.signal), {
      processed: 1,
      missing: 0,
    });
    a.equal(uploads, 1);
    const remoteState = await repo.getSyncState(snapshot.novel.id);
    a.equal(remoteState!.cover!.publication!.public_url, published.cover_url);
    const before = (
      await pool.query(
        'SELECT updated_at,content_hash,source_published_at,content_html,content_text FROM chapters WHERE id=$1',
        [chapterRef.id],
      )
    ).rows[0];
    a.equal(before.source_published_at.toISOString(), '2025-02-04T09:31:29.000Z');
    const again = await service.sync(url, { chapterUrls: new Set([chapter]) });
    a.equal(again.skipped, 1);
    a.equal(
      (
        await pool.query('SELECT cover_url FROM catalog_novel_covers WHERE novel_id=$1', [
          snapshot.novel.id,
        ])
      ).rows[0].cover_url,
      published.cover_url,
    );
    a.deepEqual(await stats(), { novels: 1, chapters: 46, complete: 1, genres: 5, tags: 17 });
    a.equal(
      (
        await pool.query('SELECT updated_at FROM chapters WHERE id=$1', [chapterRef.id])
      ).rows[0].updated_at.toISOString(),
      before.updated_at.toISOString(),
    );
    await a.rejects(
      pool.query('UPDATE novels SET title=$1', ['語'.repeat(513)]),
      (e: unknown) => e instanceof Error && 'code' in e && e.code === '22001',
    );
    await pool.query('UPDATE novels SET title=$1', ['語'.repeat(512)]);
    await a.rejects(pool.query('UPDATE novels SET rating_value=-1'));
    await a.rejects(pool.query("UPDATE novels SET rating_value='NaN'"));
    await a.rejects(pool.query("UPDATE chapters SET listed_published_date='2025-02-31'"));
    await a.rejects(
      pool.query("UPDATE chapters SET content_status='complete' WHERE content_status='pending'"),
    );
    const bad = structuredClone(snapshot);
    bad.novel.title = 'Do not commit';
    bad.novel.genres.push({ ...bad.novel.genres[0]!, slug: 'oversize', name: 'x'.repeat(256) });
    await a.rejects(repo.saveInventory(bad, null));
    a.equal((await pool.query('SELECT title FROM novels')).rows[0].title, '語'.repeat(512));
    await repo.recordFailure(chapterRef.id, 'Synthetic retry failure');
    a.equal(await repo.hasContent(chapterRef.id), true);
    a.equal(
      (await pool.query('SELECT content_hash FROM chapters WHERE id=$1', [chapterRef.id])).rows[0]
        .content_hash,
      before.content_hash,
    );
    // Chapter illustrations are neither downloaded nor persisted; cover remains WebP.
    const originalChapter = source.chapter.bind(source);
    const originalAsset = source.asset.bind(source);
    source.asset = async (input) => {
      a.ok(!input.includes('pbs.twimg.com'), 'chapter image must never be fetched');
      return originalAsset(input);
    };
    source.chapter = async (ref) => {
      const page = await originalChapter(ref);
      page.raw.html +=
        '<p>Keep this narration.</p><img src="https://pbs.twimg.com/blocked.png" alt="Ignored"/>';
      return page;
    };
    await service.sync(url, { chapterUrls: new Set([chapter]), refresh: true });
    a.equal((await pool.query('SELECT count(*)::int AS n FROM chapter_assets')).rows[0].n, 0);
    a.equal((await pool.query('SELECT count(*)::int AS n FROM assets')).rows[0].n, 1);
    const stored = (
      await pool.query('SELECT content_html,content_text FROM chapters WHERE id=$1', [
        chapterRef.id,
      ])
    ).rows[0];
    a.doesNotMatch(stored.content_html, /<img|pbs\.twimg/);
    a.match(stored.content_text, /Keep this narration/);
    a.equal((await service.sync(url, { chapterUrls: new Set([chapter]) })).skipped, 1);
    source.chapter = originalChapter;
    source.asset = originalAsset;
    // The sequence constraint permits swapping all positions inside one transaction.
    const reverse = structuredClone(snapshot);
    reverse.orderVerified = true;
    reverse.chapters.forEach((ref, i) => (ref.sequenceIndex = i));
    await repo.saveInventory(reverse, null);
    reverse.chapters.forEach((ref, i) => (ref.sequenceIndex = 45 - i));
    await repo.saveInventory(reverse, null);
    a.equal(
      (
        await pool.query('SELECT sequence_index FROM chapters WHERE id=$1', [
          reverse.chapters[0]!.id,
        ])
      ).rows[0].sequence_index,
      45,
    );
    await a.rejects(
      pool.query(
        "INSERT INTO novel_genres(novel_id,genre_slug,source_id) VALUES($1,$2,'sakuranovel')",
        ['0'.repeat(64), 'action'],
      ),
    );
    // Exercise the compiled entrypoint and automatic .env handling with an isolated schema.
    const separator = process.env.TEST_DATABASE_URL!.includes('?') ? '&' : '?';
    const connection =
      process.env.TEST_DATABASE_URL +
      separator +
      'options=' +
      encodeURIComponent(`-c search_path=${schema} -c timezone=UTC`);
    const cli = spawnSync(
      process.execPath,
      [
        'dist/cli.js',
        'catalog:import',
        'examples/page title novel.html',
        'examples/page detail novel.html',
        '--data-dir',
        join(root, 'bridge'),
        '--storage-dir',
        root,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: connection, DATABASE_SSL: 'disable' },
      },
    );
    a.equal(cli.status, 0, cli.stderr);
    a.match(cli.stdout, /skipped 1/);
    a.deepEqual(await stats(), { novels: 1, chapters: 46, complete: 1, genres: 5, tags: 17 });
    // Reused Chrome extension transport -> catalog parser -> real PostgreSQL.
    const bridgeHome = join(root, 'extension');
    await mkdir(bridgeHome);
    const token = 'a'.repeat(64);
    await writeFile(join(bridgeHome, 'extension-token'), token, { mode: 0o600 });
    const html = await readFile('examples/page title novel.html', 'utf8');
    const coverBytes = await readFile('examples/page title novel_files/tang.jpg');
    const live = spawn(
      process.execPath,
      [
        'dist/cli.js',
        'catalog:sync',
        url,
        '--metadata-only',
        '--browser',
        'extension',
        '--data-dir',
        bridgeHome,
        '--storage-dir',
        root,
      ],
      {
        env: { ...process.env, DATABASE_URL: connection, DATABASE_SSL: 'disable' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let log = '',
      stderr = '',
      peer: net.Socket | undefined;
    const decoder = new FrameDecoder();
    const visited: string[] = [];
    live.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    live.stdout.on('data', (chunk) => {
      log += chunk;
      if (peer || !log.includes('[CONNECT]')) return;
      peer = net.createConnection(bridgePath(bridgeHome));
      peer.on('error', () => live.kill('SIGTERM'));
      peer.on('connect', () => peer!.write(frame({ type: 'hello', token })));
      peer.on('data', (chunk) => {
        for (const raw of decoder.push(chunk)) {
          const request = raw as { id?: number; method?: string; params?: { url?: string } };
          if (!request.id) continue;
          let result: unknown;
          if (request.method === 'ping') result = { version: 1 };
          else if (request.method === 'asset')
            result = { base64: coverBytes.toString('base64'), mime: 'image/jpeg' };
          else {
            visited.push(request.params?.url ?? url);
            result = { url, html };
          }
          peer!.write(frame({ id: request.id, ok: true, result }));
        }
      });
    });
    const timeout = setTimeout(() => live.kill('SIGTERM'), 20000);
    try {
      const exit = await new Promise<number | null>((resolve, reject) => {
        live.once('error', reject);
        live.once('exit', resolve);
      });
      a.equal(exit, 0, stderr + log);
      a.deepEqual(visited, [url]);
      a.match(log, /\[DONE\]/);
      a.deepEqual(await stats(), { novels: 1, chapters: 46, complete: 1, genres: 5, tags: 17 });
      const missingSeries = await repo.missingSeries('sakuranovel');
      a.equal(missingSeries.length, 1);
      a.equal(missingSeries[0]!.url, url);
      a.equal(missingSeries[0]!.pending, 45);
      a.deepEqual(await repo.missingSeries('other-source'), []);
      const missing = await repo.missingChapters(url);
      a.equal(missing.novelId, snapshot.novel.id);
      a.equal(missing.title, snapshot.novel.title);
      a.equal(missing.chapters.length, 45);
      a.ok(missing.chapters.every((c) => c.id !== chapterRef.id));
      a.ok(missing.chapters.every((c) => c.url && c.rawLabel && c.rawIndex >= 0));
    } finally {
      clearTimeout(timeout);
      peer?.destroy();
      live.kill();
    }
    // A second site's matching title/slugs are distinct listings and taxonomy.
    const other = structuredClone(snapshot);
    other.source = {
      id: 'other_novels',
      name: 'Other Novels',
      base_url: 'https://novels.example/',
    };
    const replaceHost = (input: string) =>
      input.replace('https://sakuranovel.id/', other.source.base_url);
    other.novel.source_url = replaceHost(other.novel.source_url);
    other.novel.id = hash(other.novel.source_url);
    other.novel.genres.forEach((g) => (g.source_url = replaceHost(g.source_url)));
    other.novel.tags.forEach((tag) => (tag.source_url = replaceHost(tag.source_url)));
    other.novel.genres[0]!.name = 'Other Action';
    other.novel.genres.push({
      slug: 'other-exclusive',
      name: 'Other Exclusive',
      source_url: 'https://novels.example/genre/other-exclusive/',
    });
    other.chapters.forEach((ref) => {
      ref.url = replaceHost(ref.url);
      ref.id = hash(ref.url);
    });
    await repo.saveInventory(other, null);
    await repo.saveInventory(other, null);
    a.equal(
      (
        await pool.query('SELECT count(*)::int AS n FROM novels WHERE slug=$1', [
          snapshot.novel.slug,
        ])
      ).rows[0].n,
      2,
    );
    a.equal(
      (
        await pool.query('SELECT name FROM genres WHERE source_id=$1 AND slug=$2', [
          'sakuranovel',
          snapshot.novel.genres[0]!.slug,
        ])
      ).rows[0].name,
      snapshot.novel.genres[0]!.name,
    );
    a.equal(
      (
        await pool.query('SELECT name FROM genres WHERE source_id=$1 AND slug=$2', [
          'other_novels',
          other.novel.genres[0]!.slug,
        ])
      ).rows[0].name,
      'Other Action',
    );
    await a.rejects(
      pool.query('INSERT INTO novel_genres(novel_id,source_id,genre_slug) VALUES($1,$2,$3)', [
        snapshot.novel.id,
        'other_novels',
        'other-exclusive',
      ]),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === '23503',
    );
    // Durable re-fetch marker survives an interrupted metadata-only update.
    const changed = structuredClone(snapshot);
    changed.chapters.find((c) => c.id === chapterRef.id)!.rawLabel += ' revised';
    const contentBefore = (
      await pool.query('SELECT content_hash FROM chapters WHERE id=$1', [chapterRef.id])
    ).rows[0].content_hash;
    await repo.saveInventory(changed, null);
    await repo.saveInventory(changed, null);
    const marker = (await repo.getSyncState(snapshot.novel.id))!.chapters.find(
      (c) => c.id === chapterRef.id,
    )!;
    a.equal(marker.complete, true);
    a.equal(marker.retryRequired, true);
    a.equal(
      (await pool.query('SELECT content_hash FROM chapters WHERE id=$1', [chapterRef.id])).rows[0]
        .content_hash,
      contentBefore,
    );
    await repo.saveInventory(snapshot, null);
    a.equal(
      (await repo.getSyncState(snapshot.novel.id))!.chapters.find((c) => c.id === chapterRef.id)!
        .retryRequired,
      true,
    );
    a.equal((await service.sync(url, { chapterUrls: new Set([chapter]) })).saved, 1);
    a.equal(
      (await repo.getSyncState(snapshot.novel.id))!.chapters.find((c) => c.id === chapterRef.id)!
        .retryRequired,
      false,
    );
    const replaced = structuredClone(snapshot);
    const oldId = replaced.chapters[0]!.id;
    replaced.chapters[0]!.url = 'https://sakuranovel.id/replaced-inventory-entry/';
    replaced.chapters[0]!.id = hash(replaced.chapters[0]!.url);
    await repo.saveInventory(replaced, null);
    const state = (await repo.getSyncState(snapshot.novel.id))!;
    a.equal(state.chapters.filter((c) => c.current).length, 46);
    a.equal(state.chapters.find((c) => c.id === oldId)!.current, false);
    a.equal(state.chapters.find((c) => c.id === replaced.chapters[0]!.id)!.complete, false);
  },
);

test(
  'source migration backfills existing SakuraNovel rows without changing IDs or complete content',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const schema = 'catalog_upgrade_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    const sql = await readFile(
      new URL('../src/modules/catalog/migrations/001_catalog.sql', import.meta.url),
      'utf8',
    );
    await pool.query(sql);
    await pool.query(
      'CREATE TABLE catalog_migrations(version varchar(100) PRIMARY KEY,digest varchar(64) NOT NULL,applied_at timestamptz(3) NOT NULL DEFAULT now())',
    );
    await pool.query('INSERT INTO catalog_migrations(version,digest) VALUES($1,$2)', [
      '001_catalog.sql',
      hash(sql),
    ]);
    const id = hash(url),
      chapterId = hash(chapter),
      content = '<p>Legacy content</p>';
    await pool.query('INSERT INTO novels(id,source_url,slug,title) VALUES($1,$2,$3,$4)', [
      id,
      url,
      'entomologist-in-sichuan-tang-clan',
      'Legacy novel',
    ]);
    await pool.query(
      "INSERT INTO chapters(id,novel_id,source_url,raw_label,raw_index,kind,content_html,content_text,content_hash,content_status,content_scraped_at) VALUES($1,$2,$3,'Chapter 43',0,'main',$4,'Legacy content',$5,'complete',now())",
      [chapterId, id, chapter, content, hash(content)],
    );
    await pool.query(
      "INSERT INTO genres(slug,name,source_url) VALUES('action','Action','https://sakuranovel.id/genre/action/')",
    );
    await pool.query(
      "INSERT INTO tags(slug,name,source_url) VALUES('insects','Insects','https://sakuranovel.id/tag/insects/')",
    );
    await pool.query("INSERT INTO novel_genres(novel_id,genre_slug) VALUES($1,'action')", [id]);
    await pool.query("INSERT INTO novel_tags(novel_id,tag_slug) VALUES($1,'insects')", [id]);
    await a.rejects(requireSchema(pool), /belum lengkap/);
    await migrate(pool);
    await migrate(pool);
    await requireSchema(pool);
    const saved = (
      await pool.query(
        'SELECT c.id,c.content_html,c.content_status,n.source_id FROM chapters c JOIN novels n ON n.id=c.novel_id',
      )
    ).rows[0];
    a.deepEqual(saved, {
      id: chapterId,
      content_html: content,
      content_status: 'complete',
      source_id: 'sakuranovel',
    });
    a.equal(
      (await pool.query('SELECT source_id FROM novel_genres')).rows[0].source_id,
      'sakuranovel',
    );
    a.equal(
      (await pool.query('SELECT source_id FROM novel_tags')).rows[0].source_id,
      'sakuranovel',
    );
  },
);

test(
  'PostgreSQL persists terminal chapter failures and excludes them from scraping and sync-empty',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const schema = 'terminal_test_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await migrate(pool);
    const browser = await SavedPagesBrowser.openFiles(['examples/page title novel.html']);
    const source = new SakuraCatalogSource(browser);
    const snapshot = await source.discover(url);
    const selected = snapshot.chapters.slice(0, 3);
    const calls: string[] = [];
    source.chapter = async (ref) => {
      calls.push(ref.id);
      if (ref.id !== selected[0]!.id && ref.id !== selected[2]!.id)
        throw new PageParseError(
          'Parser chapter: Identitas judul chapter berbeda; review diperlukan.',
          3,
          'chapter',
        );
      return {
        title: ref.rawLabel,
        raw: { html: ref.id === selected[2]!.id ? '<p>Narrative.</p>' : '<img src="only.png">' },
        source_published_at: null,
        source_updated_at: null,
        uploader_name: null,
      };
    };
    const repo = new PostgresCatalogRepository(pool);
    const service = new CatalogSyncService(
      repo,
      source,
      {
        put: async () => {
          throw new Error('Skip cover');
        },
        verify: async () => false,
      },
      () => {},
    );
    const result = await service.sync(url, { chapterUrls: new Set(selected.map((c) => c.url)) });
    a.equal(result.failed, 2);
    a.equal(result.saved, 1);
    const failed = (
      await pool.query('SELECT content_status,last_error,content_html FROM chapters WHERE id=$1', [
        selected[0]!.id,
      ])
    ).rows[0];
    a.equal(failed.content_status, 'failed');
    a.match(failed.last_error, /tanpa teks/);
    a.equal(failed.content_html, null);
    const parserFailure = (
      await pool.query('SELECT content_status,last_error FROM chapters WHERE id=$1', [
        selected[1]!.id,
      ])
    ).rows[0];
    a.equal(parserFailure.content_status, 'failed');
    a.match(parserFailure.last_error, /Identitas judul chapter berbeda/);
    a.equal(await repo.hasContent(selected[0]!.id), false);
    const state = await repo.getSyncState(snapshot.novel.id);
    a.equal(state!.chapters.find((c) => c.id === selected[0]!.id)?.terminalFailure, true);
    a.equal(state!.chapters.find((c) => c.id === selected[0]!.id)?.retryRequired, false);
    calls.length = 0;
    await service.sync(url, { chapterUrls: new Set(selected.map((c) => c.url)) });
    a.deepEqual(calls, []);
    const missing = await repo.missingChapters(url);
    a.equal(missing.chapters.length, snapshot.chapters.length - 3);
    a.ok(missing.chapters.every((c) => !selected.some((ref) => ref.id === c.id)));
    const next = { ...missing, chapters: missing.chapters.slice(0, 2) };
    const emptyResult = await service.syncMissing(next);
    a.equal(emptyResult.status, 'complete');
    a.equal(emptyResult.failed, 2);
    a.equal(emptyResult.saved, 0);
    const after = await repo.missingChapters(url);
    a.equal(after.chapters.length, missing.chapters.length - 2);
    a.equal((await repo.missingSeries('sakuranovel'))[0]!.pending, after.chapters.length);
    await a.rejects(
      pool.query("UPDATE chapters SET content_status='complete' WHERE id=$1", [selected[0]!.id]),
    );
  },
);
