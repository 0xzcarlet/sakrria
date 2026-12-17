import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { AppError } from './types.js';
import { atomicJson } from './util.js';
export async function checkWithEpubCheck(bytes: Uint8Array, jar: string, root: string) {
  const dir = await mkdtemp(join(tmpdir(), 'sakura-release-check-'));
  try {
    const path = join(dir, 'candidate.epub');
    await writeFile(path, bytes, { mode: 0o600 });
    const result = spawnSync('java', ['-jar', resolve(jar), path, '--failonwarnings'], {
      encoding: 'utf8',
      timeout: 300000,
      maxBuffer: 16 * 1024 * 1024,
    });
    await atomicJson(join(root, 'epubcheck-report.json'), {
      checkedAt: new Date().toISOString(),
      status: result.status,
      output: result.stdout ?? '',
      errors: result.stderr ?? '',
      runtimeFailure: !!result.error,
    });
    if (result.error || result.status !== 0)
      throw new AppError(
        `EPUBCheck gagal. Lihat ${join(root, 'epubcheck-report.json')}. Output tidak diterbitkan.`,
        5,
      );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
