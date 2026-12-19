import { mkdir, writeFile, readFile, rename, link, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateEpub } from './validator.js';
export async function publishEpub(output: string, bytes: Uint8Array, overwrite = false) {
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  const temp = `${output}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    validateEpub(await readFile(temp));
    if (overwrite) await rename(temp, output);
    else await link(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
}

import type { BookOutput } from './ports.js';
import type { JobRepository } from '../storage/ports.js';
import { exists } from '../../shared/filesystem.js';
import { hash } from '../../shared/hash.js';
import { checkWithEpubCheck } from './epubcheck.js';
export class FileBookOutput implements BookOutput {
  exists = exists;
  publish = publishEpub;
  async digest(path: string) {
    try {
      return hash(await readFile(path));
    } catch {
      return null;
    }
  }
  check(bytes: Uint8Array, jar: string, repository: JobRepository) {
    return checkWithEpubCheck(bytes, jar, repository);
  }
}
