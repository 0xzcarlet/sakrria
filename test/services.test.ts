import test from 'node:test';
import a from 'node:assert/strict';
import { createJobServices } from '../src/app/composition.js';
import { NovelWorkflow } from '../src/app/novel-workflow.js';
import type { JobRepository, JobDocument } from '../src/modules/storage/ports.js';
import type {
  Asset,
  ChapterCache,
  ChapterRef,
  Evidence,
  Manifest,
} from '../src/modules/novel/models.js';
import type { BookOutput } from '../src/modules/epub/ports.js';
import { validateChapterRecord } from '../src/modules/storage/chapter-validation.js';
import { validateEpub } from '../src/modules/epub/validator.js';
import { hash } from '../src/shared/hash.js';
import { FakeSource } from './helpers.js';

class MemoryRepository implements JobRepository {
  documents = new Map<JobDocument, unknown>();
  chapters = new Map<string, ChapterCache>();
  evidence = new Map<string, Evidence>();
  location(document: JobDocument) {
    return `memory:${document}`;
  }
  async hasDocument(document: JobDocument) {
    return this.documents.has(document);
  }
  async readDocument<T>(document: JobDocument): Promise<T> {
    if (!this.documents.has(document)) throw new Error('Missing document');
    return structuredClone(this.documents.get(document)) as T;
  }
  async writeDocument(document: JobDocument, value: unknown) {
    this.documents.set(document, structuredClone(value));
  }
  async getChapter(manifest: Manifest, ref: ChapterRef) {
    const value = this.chapters.get(ref.id);
    if (!value) return null;
    try {
      validateChapterRecord(manifest, ref, value);
      return structuredClone(value);
    } catch {
      return null;
    }
  }
  async putChapter(value: ChapterCache) {
    this.chapters.set(value.chapterId, structuredClone(value));
  }
  async getEvidence(id: string) {
    return structuredClone(this.evidence.get(id) ?? null);
  }
  async putEvidence(value: Evidence) {
    this.evidence.set(value.chapterId, structuredClone(value));
  }
  async readAsset(_asset: Asset): Promise<Uint8Array> {
    throw new Error('No assets in fixture');
  }
}
function setup() {
  const repository = new MemoryRepository();
  const books = new Map<string, Uint8Array>();
  const output: BookOutput = {
    exists: async (path) => books.has(path),
    publish: async (path, bytes) => {
      validateEpub(bytes);
      books.set(path, bytes);
    },
    digest: async (path) => (books.has(path) ? hash(books.get(path)!) : null),
    check: async () => {
      throw new Error('External checker not part of memory fixture');
    },
  };
  const services = createJobServices({
    repository,
    output,
    assets: () => ({
      add: async () => {
        throw new Error('No assets');
      },
    }),
  });
  return { ...services, repository, books };
}
const silent = () => {};

test('services collect, resume and export through injected repositories without filesystem/browser adapters', async () => {
  const services = setup();
  const source = new FakeSource();
  const manifest = await services.manifests.prepare(source, {}, services.checkpoint);
  source.failAt = manifest.chapters[1]!.id;
  await a.rejects(services.collection.collect(source, manifest, services.checkpoint, silent, {}));
  a.equal(services.repository.chapters.size, 1);
  source.calls = [];
  source.failAt = undefined;
  await services.collection.collect(source, manifest, services.checkpoint, silent, {});
  a.deepEqual(
    source.calls,
    manifest.chapters.slice(1).map((ref) => ref.id),
  );
  a.equal(services.books.size, 0, 'collection may be reused without EPUB export');
  a.equal(services.checkpoint.state, 'VALIDATING');
  await services.exporter.build(manifest, services.checkpoint, silent, {
    output: '/memory/book.epub',
  });
  a.equal(services.books.size, 1);
  a.equal((await services.status.get()).state, 'COMPLETE');
  const first = manifest.chapters[0]!;
  services.repository.chapters.get(first.id)!.content += '<p>tampered</p>';
  a.equal((await services.status.get()).state, 'INCOMPLETE');
  await a.rejects(
    services.exporter.build(manifest, services.checkpoint, silent, {
      output: '/memory/corrupt.epub',
    }),
    /Cache tidak valid/,
  );
  a.equal(services.books.size, 1);
});

test('application workflow handles plan, run and offline build using the same injected services', async () => {
  const services = setup();
  const source = new FakeSource();
  const workflow = new NovelWorkflow(services, silent);
  await workflow.run('plan', source, {});
  a.equal(source.calls.length, 0);
  await workflow.run('run', source, { output: '/memory/first.epub' });
  a.equal(source.calls.length, 3);
  await workflow.run('build', undefined, { output: '/memory/second.epub' });
  a.equal(services.books.size, 2);
  a.equal(source.calls.length, 3, 'offline build must not fetch content');
});
