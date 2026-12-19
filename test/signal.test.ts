import test from 'node:test';
import a from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temp } from './helpers.js';
import { atomicJson, readJson } from '../src/shared/filesystem.js';
import { seriesDir } from '../src/modules/storage/filesystem/chapter-cache.js';
import type { ChapterCache } from '../src/modules/novel/models.js';

test('AC10 real SIGINT checkpoint survives and CLI resumes without rewriting completed cache', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Windows process termination does not deliver POSIX SIGINT to child processes.');
    return;
  }
  const root = await temp(t);
  const chapters = Array.from({ length: 150 }, (_, i) => ({
    id: `c${i}`,
    label: `Chapter ${i}`,
    file: `c${i}.html`,
  }));
  await Promise.all(
    chapters.map((c, i) =>
      writeFile(
        join(root, c.file),
        `<article id="chapter-content"><p>Konten orisinal chapter ${i}.</p></article>`,
      ),
    ),
  );
  const input = join(root, 'input.json');
  await atomicJson(input, {
    version: 1,
    id: 'signal',
    title: 'Signal',
    rights: { statement: 'Synthetic original' },
    chapters,
  });
  const home = join(root, 'data');
  const output = join(root, 'signal.epub');
  const args = ['--import', 'tsx', 'src/cli.ts', 'import', input, '--data-dir', home, '-o', output];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let sent = false;
  child.stdout.on('data', (chunk: Buffer) => {
    if (!sent && chunk.toString().includes('[PROGRESS]')) {
      sent = true;
      child.kill('SIGINT');
    }
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  a.equal(sent, true);
  a.equal(code, 130);
  const cacheRoot = seriesDir(home, 'urn:local:signal');
  const before = await readJson<ChapterCache>(join(cacheRoot, 'chapters', 'c0.json'));
  const cp = await readJson<{ state: string; validCount: number }>(
    join(cacheRoot, 'checkpoint.json'),
  );
  a.equal(cp.state, 'PAUSED');
  a.ok(cp.validCount >= 1 && cp.validCount < 150);
  const resumed = spawnSync(process.execPath, args, { encoding: 'utf8' });
  a.equal(resumed.status, 0, resumed.stderr);
  const after = await readJson<ChapterCache>(join(cacheRoot, 'chapters', 'c0.json'));
  a.equal(after.fetchedAt, before.fetchedAt);
});
