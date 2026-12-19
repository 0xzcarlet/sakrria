import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defaultHome } from '../src/app/config.js';
import { readJson, exists, atomicJson } from '../src/shared/filesystem.js';
import { acquireLock } from '../src/modules/storage/filesystem/process-lock.js';
const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const home = resolve(process.argv[2] ?? defaultHome());
if (!['darwin', 'linux'].includes(process.platform))
  throw new Error(
    'Installer ini mendukung macOS/Linux. Native host Windows membutuhkan executable tersendiri.',
  );
const manifest = await readJson<{ key: string }>(join(project, 'ekstensi', 'manifest.json'));
const id = [
  ...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32),
]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join('');
if (!(await exists(join(project, 'dist', 'native-host.js'))))
  throw new Error('Jalankan npm run build lebih dahulu.');
await mkdir(home, { recursive: true, mode: 0o700 });
await chmod(home, 0o700);
const release = await acquireLock(join(home, 'process.lock'));
try {
  const installDir = join(home, 'native-host');
  await mkdir(installDir, { recursive: true, mode: 0o700 });
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const launcher = join(installDir, 'launch.sh');
  await writeFile(
    launcher,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(project, 'dist', 'native-host.js'))} ${quote(home)} "$@"\n`,
    { mode: 0o700 },
  );
  await chmod(launcher, 0o700);
  const token = join(home, 'extension-token');
  if (!(await exists(token)))
    await writeFile(token, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  const hostDir =
    process.platform === 'darwin'
      ? join(
          homedir(),
          'Library',
          'Application Support',
          'Google',
          'Chrome',
          'NativeMessagingHosts',
        )
      : join(homedir(), '.config', 'google-chrome', 'NativeMessagingHosts');
  await mkdir(hostDir, { recursive: true, mode: 0o700 });
  const hostPath = join(hostDir, 'id.sakuranovel.epub.json');
  await atomicJson(hostPath, {
    name: 'id.sakuranovel.epub',
    description: 'Sakura EPUB local bridge',
    path: launcher,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${id}/`],
  });
  console.log(
    `Native host: ${hostPath}\nExtension ID: ${id}\nData directory: ${home}\nLoad unpacked: ${join(project, 'ekstensi')}`,
  );
} finally {
  await release();
}
