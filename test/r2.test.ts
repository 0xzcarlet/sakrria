import test from 'node:test';
import a from 'node:assert/strict';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetStorageConfig, type R2Config } from '../src/modules/storage/r2/config.js';
import {
  R2Publisher,
  createR2Client,
  type R2ObjectClient,
  type R2ObjectInfo,
} from '../src/modules/storage/r2/publisher.js';
import { R2Assets } from '../src/modules/catalog/r2-assets.js';
import { WebpAssets } from '../src/modules/catalog/webp-assets.js';
import { CatalogSyncService } from '../src/modules/catalog/sync.service.js';
import type { CatalogRepository, CatalogSource } from '../src/modules/catalog/ports.js';
import type { StoredAsset } from '../src/modules/catalog/models.js';
import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
const config: R2Config = {
  mode: 'r2',
  accountId: 'a'.repeat(32),
  accessKeyId: 'test-access',
  secretAccessKey: 'SECRET_TEST_VALUE',
  bucket: 'novel-covers',
  prefix: 'covers',
  publicBaseUrl: 'https://images.example.com',
};
const env = {
  CATALOG_ASSET_STORAGE: 'r2',
  R2_ACCOUNT_ID: config.accountId,
  R2_ACCESS_KEY_ID: config.accessKeyId,
  R2_SECRET_ACCESS_KEY: config.secretAccessKey,
  R2_BUCKET: config.bucket,
  R2_PUBLIC_BASE_URL: config.publicBaseUrl,
};
function fake() {
  const objects = new Map<string, R2ObjectInfo>();
  let uploads = 0,
    heads = 0;
  const client: R2ObjectClient = {
    head: async (key) => {
      heads++;
      return objects.get(key) ?? null;
    },
    put: async (key, bytes, asset) => {
      uploads++;
      objects.set(key, { length: bytes.length, type: asset.mime_type, hash: asset.id });
    },
    close: () => {},
  };
  return {
    client,
    objects,
    get uploads() {
      return uploads;
    },
    get heads() {
      return heads;
    },
  };
}
test('R2 config is opt-in and rejects incomplete config and non-public URLs without exposing secrets', () => {
  a.deepEqual(assetStorageConfig({}), { mode: 'local' });
  a.deepEqual(assetStorageConfig(env), config);
  for (const name of [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET',
    'R2_PUBLIC_BASE_URL',
  ]) {
    const bad = { ...env, [name]: '' };
    a.throws(
      () => assetStorageConfig(bad),
      (e) =>
        e instanceof Error &&
        e.message.includes(name) &&
        !e.message.includes(config.secretAccessKey),
    );
  }
  for (const url of [
    'http://images.example.com',
    'https://user:pass@images.example.com',
    'https://images.example.com/?token=secret',
    'https://images.example.com/#secret',
    `https://${config.accountId}.r2.cloudflarestorage.com`,
  ])
    a.throws(() => assetStorageConfig({ ...env, R2_PUBLIC_BASE_URL: url }));
  a.throws(() => assetStorageConfig({ ...env, R2_KEY_PREFIX: '../covers' }));
  a.throws(() => assetStorageConfig({ ...env, R2_BUCKET: 'bad/bucket' }));
});
test('SDK adapter sends WebP metadata/cache headers, treats only 404 as missing, and propagates 403', async () => {
  const commands: Array<HeadObjectCommand | PutObjectCommand> = [];
  let status = 404;
  const client = {
    send: async (command: HeadObjectCommand | PutObjectCommand) => {
      commands.push(command);
      if (command instanceof HeadObjectCommand) throw { $metadata: { httpStatusCode: status } };
      return {};
    },
    destroy: () => {},
  } as unknown as S3Client;
  const store = createR2Client(config, client);
  a.equal(await store.head('covers/a.webp'), null);
  status = 403;
  await a.rejects(store.head('covers/a.webp'));
  const asset = {
    id: 'a'.repeat(64),
    storage_key: `assets/${'a'.repeat(64)}.webp`,
    mime_type: 'image/webp' as const,
    byte_size: 3,
    width: 1,
    height: 1,
  };
  await store.put('covers/a.webp', new Uint8Array([1, 2, 3]), asset);
  const input = commands.at(-1)!.input as PutObjectCommand['input'];
  a.equal(input.Bucket, config.bucket);
  a.equal(input.ContentType, 'image/webp');
  a.equal(input.CacheControl, 'public, max-age=31536000, immutable');
  a.equal(input.Metadata?.sha256, asset.id);
  a.equal(input.ContentLength, 3);
});
test('five workers share one cover upload, reuse a remote object without local file and republish URL without reupload', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sakura-r2-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = await sharp({ create: { width: 3, height: 4, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const local = new WebpAssets(root, async () => bytes),
    asset = await local.put('https://example.com/cover.png');
  const remote = fake(),
    publisher = new R2Publisher(config, remote.client);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => publisher.prepare(asset, () => local.read(asset))),
  );
  a.equal(remote.uploads, 1);
  a.equal(remote.heads, 1);
  a.equal(results[0]!.publication!.public_url, `${config.publicBaseUrl}/covers/${asset.id}.webp`);
  await rm(join(root, asset.storage_key));
  const wrapper = new R2Assets(
    local,
    new R2Publisher({ ...config, publicBaseUrl: 'https://new.example.com' }, remote.client),
  );
  a.equal(await wrapper.verify(results[0]!), true);
  a.equal(
    (await wrapper.prepare(asset)).publication!.public_url,
    `https://new.example.com/covers/${asset.id}.webp`,
  );
  a.equal(remote.uploads, 1);
});
test('failed uploads are retried, corrupt bytes never upload and errors are sanitized', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { hash } = await import('../src/shared/hash.js');
  const id = hash(bytes),
    asset: StoredAsset = {
      id,
      storage_key: `assets/${id}.webp`,
      mime_type: 'image/webp',
      byte_size: 3,
      width: 1,
      height: 1,
    };
  let attempts = 0;
  const remote = fake();
  const publisher = new R2Publisher(config, {
    ...remote.client,
    put: async (...args) => {
      if (++attempts === 1) throw Error(config.secretAccessKey);
      return remote.client.put(...args);
    },
  });
  await a.rejects(
    publisher.prepare(asset, async () => bytes),
    (e) => e instanceof Error && !e.message.includes(config.secretAccessKey),
  );
  await publisher.prepare(asset, async () => bytes);
  a.equal(attempts, 2);
  const fresh = fake();
  await a.rejects(
    new R2Publisher(config, fresh.client).prepare(asset, async () => new Uint8Array([3, 2, 1])),
    /rusak/,
  );
  a.equal(fresh.uploads, 0);
  const aborted = new AbortController();
  aborted.abort();
  await a.rejects(
    new R2Publisher(config, fresh.client).prepare(asset, async () => bytes, aborted.signal),
    /dibatalkan/,
  );
});
test('unchanged local cover is prepared for R2 without refetching source; publication failure stops sync', async (t) => {
  const { SavedPagesBrowser } = await import('../src/modules/sources/saved-pages.browser.js');
  const { SakuraCatalogSource } =
    await import('../src/modules/sources/sakuranovel/catalog.source.js');
  const browser = await SavedPagesBrowser.openFiles(['examples/page title novel.html']);
  const source = new SakuraCatalogSource(browser);
  const snapshot = await source.discover(
    'https://sakuranovel.id/series/entomologist-in-sichuan-tang-clan/',
  );
  const root = await mkdtemp(join(tmpdir(), 'sakura-r2-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = new WebpAssets(root, (u) => source.asset(u));
  const cover = await local.put(snapshot.novel.cover_source_url!);
  let saved: StoredAsset | null = null,
    fetches = 0;
  const repo = {
    getSyncState: async () => ({
      chapters: [],
      cover,
      coverSourceUrl: snapshot.novel.cover_source_url,
    }),
    saveInventory: async (_s: unknown, c: StoredAsset | null) => {
      saved = c;
    },
  } as unknown as CatalogRepository;
  const sourceStub = {
    discover: async () => snapshot,
    asset: async () => {
      fetches++;
      throw Error('must not refetch cover');
    },
  } as unknown as CatalogSource;
  const remote = fake();
  await new CatalogSyncService(
    repo,
    sourceStub,
    new R2Assets(local, new R2Publisher(config, remote.client)),
    () => {},
  ).sync(snapshot.novel.source_url, { metadataOnly: true });
  a.equal(fetches, 0);
  a.equal(remote.uploads, 1);
  a.ok((saved as StoredAsset | null)?.publication?.public_url);
  saved = null;
  const denied = new R2Publisher(config, {
    ...remote.client,
    head: async () => {
      throw Error('forbidden');
    },
  });
  await a.rejects(
    new CatalogSyncService(repo, sourceStub, new R2Assets(local, denied), () => {}).sync(
      snapshot.novel.source_url,
      { metadataOnly: true },
    ),
    /R2/,
  );
  a.equal(saved, null);
});

test('R2 permission failures identify PUT/HEAD and safe HTTP status without leaking SDK messages', async () => {
  const { r2Error } = await import('../src/modules/storage/r2/errors.js');
  const denied = r2Error(
    { name: 'AccessDenied', $metadata: { httpStatusCode: 403 }, message: config.secretAccessKey },
    'PUT',
  );
  a.match(denied.message, /PUT.*403/);
  a.match(denied.message, /Object Read & Write/);
  a.doesNotMatch(denied.message, /SECRET_TEST_VALUE/);
  a.match(
    r2Error({ name: 'SignatureDoesNotMatch', $metadata: { httpStatusCode: 403 } }, 'HEAD').message,
    /Autentikasi/,
  );
  a.match(
    r2Error({ name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }, 'PUT').message,
    /Bucket R2 tidak ditemukan/,
  );
  a.doesNotMatch(
    r2Error({ name: config.secretAccessKey, message: config.secretAccessKey }, 'PUT').message,
    /SECRET_TEST_VALUE/,
  );
  const { hash } = await import('../src/shared/hash.js');
  const bytes = new Uint8Array([1, 2, 3]),
    id = hash(bytes),
    asset: StoredAsset = {
      id,
      storage_key: `assets/${id}.webp`,
      mime_type: 'image/webp',
      byte_size: 3,
      width: 1,
      height: 1,
    };
  const client = fake();
  const publisher = new R2Publisher(config, {
    ...client.client,
    put: async () => {
      throw { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } };
    },
  });
  await a.rejects(
    publisher.prepare(asset, async () => bytes),
    /PUT.*403/,
  );
  const blocked = new R2Publisher(config, {
    ...client.client,
    head: async () => {
      throw { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } };
    },
  });
  await a.rejects(
    blocked.prepare(asset, async () => bytes),
    /HEAD.*403/,
  );
});
