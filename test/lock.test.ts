import test from 'node:test';
import a from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock } from '../src/modules/storage/filesystem/process-lock.js';
import { temp } from './helpers.js';
test('one owner, unknown lock protected, proven-dead owner recovered, owned release', async (t) => {
  const root = await temp(t),
    path = join(root, 'process.lock'),
    release = await acquireLock(path);
  await a.rejects(acquireLock(path), /dipakai/);
  await release();
  await release();
  await writeFile(path, 'bad');
  await a.rejects(acquireLock(path), /belum terbukti/);
  await writeFile(path, '999999\nold');
  const next = await acquireLock(path, () => false);
  a.match(await readFile(path, 'utf8'), new RegExp(`^${process.pid}\\n`));
  await next();
});
