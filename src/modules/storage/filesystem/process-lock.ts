import { link, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../shared/errors.js';
export function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code !== 'ESRCH';
  }
}
export async function acquireLock(
  path: string,
  alive = processAlive,
): Promise<() => Promise<void>> {
  const token = `${process.pid}\n${randomUUID()}`;
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, token, { flag: 'wx', mode: 0o600 });
  try {
    for (let i = 0; i < 3; i++) {
      try {
        await link(temp, path);
        return async () => {
          try {
            if ((await readFile(path, 'utf8')) === token) await rm(path);
          } catch (e: any) {
            if (e.code !== 'ENOENT') throw e;
          }
        };
      } catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
      }
      let owner: string;
      try {
        owner = await readFile(path, 'utf8');
      } catch (e: any) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
      const pid = Number(owner.split('\n')[0]);
      if (!Number.isSafeInteger(pid) || pid < 1 || alive(pid))
        throw new AppError('Data directory sedang dipakai atau pemilik lock belum terbukti mati.');
      if ((await readFile(path, 'utf8')) === owner) await rm(path);
    }
    throw new AppError('Lock sedang diambil proses lain.');
  } finally {
    await rm(temp, { force: true });
  }
}
