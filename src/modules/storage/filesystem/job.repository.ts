import { join } from 'node:path';
import type { Asset, ChapterCache, Evidence } from '../../novel/models.js';
import type { JobRepository, JobDocument } from '../ports.js';
import { atomicJson, exists, readJson } from '../../../shared/filesystem.js';
import { assert } from '../../../shared/errors.js';
import { assetBytes } from '../../content/filesystem-assets.js';
import { loadCache, saveCache } from './chapter-cache.js';
export class FileJobRepository implements JobRepository {
  constructor(readonly root: string) {}
  location(document: JobDocument) {
    return join(this.root, `${document}.json`);
  }
  hasDocument(document: JobDocument) {
    return exists(this.location(document));
  }
  readDocument<T>(document: JobDocument) {
    return readJson<T>(this.location(document));
  }
  writeDocument(document: JobDocument, value: unknown) {
    return atomicJson(this.location(document), value);
  }
  getChapter: JobRepository['getChapter'] = (m, c) => loadCache(this.root, m, c);
  putChapter(chapter: ChapterCache) {
    return saveCache(this.root, chapter);
  }
  private evidencePath(id: string) {
    assert(/^[A-Za-z0-9_-]{1,128}$/.test(id), 'ID evidence tidak valid.');
    return join(this.root, 'inspection', `${id}.json`);
  }
  async getEvidence(id: string) {
    try {
      return await readJson<Evidence>(this.evidencePath(id));
    } catch {
      return null;
    }
  }
  putEvidence(e: Evidence) {
    return atomicJson(this.evidencePath(e.chapterId), e);
  }
  readAsset(asset: Asset) {
    return assetBytes(this.root, asset);
  }
}
