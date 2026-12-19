import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chapterRef, manifest } from '../src/modules/novel/order.js';
import type { ChapterRef, Manifest } from '../src/modules/novel/models.js';
import type { Source } from '../src/modules/sources/ports.js';
export async function temp(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'sakura-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
export function book(labels = ['Chapter 0', 'Chapter 1', 'Chapter 2']) {
  return manifest(
    { sourceUrl: 'https://sakuranovel.id/series/synthetic/', title: 'Buku Uji & Unicode 日本語' },
    labels.map((label, i) => chapterRef(`https://sakuranovel.id/synthetic-${i}/`, label, i)),
  );
}
export class FakeSource implements Source {
  calls: string[] = [];
  failAt?: string;
  changed = false;
  constructor(public m: Manifest = book()) {}
  async discover() {
    const m = structuredClone(this.m);
    if (this.changed) m.inventoryFingerprint = 'changed';
    return m;
  }
  async chapter(ref: ChapterRef) {
    this.calls.push(ref.id);
    if (ref.id === this.failAt) throw new Error('Synthetic interruption');
    return {
      html: `<p>Narasi buatan sendiri ${ref.id}.</p><p>Paragraf kedua <em>日本語 &amp; é</em>.</p>`,
    };
  }
  async asset(): Promise<Uint8Array> {
    throw new Error('No asset');
  }
}
