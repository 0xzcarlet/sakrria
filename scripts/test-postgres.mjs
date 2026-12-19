import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
const supplied = process.env.TEST_DATABASE_URL;
let root;
let started = false;
const run = (program, args, options = {}) => {
  const result = spawnSync(program, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${program} gagal (${result.status}). ${result.stderr ?? ''}`);
  return result;
};
try {
  let url = supplied;
  if (!url) {
    root = await mkdtemp(join(tmpdir(), 'sakura-pg-'));
    // Bind a free loopback port; this isolated test instance never uses the user's database.
    const socket = net.createServer();
    await new Promise((yes, no) => {
      socket.once('error', no);
      socket.listen(0, '127.0.0.1', yes);
    });
    const port = socket.address().port;
    await new Promise((yes) => socket.close(yes));
    run('initdb', [
      '-D',
      join(root, 'data'),
      '-U',
      'catalog_test',
      '--auth=trust',
      '--encoding=UTF8',
      '--no-locale',
    ]);
    run('pg_ctl', [
      '-D',
      join(root, 'data'),
      '-l',
      join(root, 'server.log'),
      '-o',
      `-h 127.0.0.1 -k ${root} -p ${port}`,
      '-w',
      'start',
    ]);
    started = true;
    url = `postgresql://catalog_test@127.0.0.1:${port}/postgres`;
  }
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      'test/catalog-postgres.test.ts',
      'test/catalog-queue-postgres.test.ts',
    ],
    { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url } },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (root) {
    const stopped = spawnSync('pg_ctl', ['-D', join(root, 'data'), '-m', 'fast', '-w', 'stop'], {
      encoding: 'utf8',
    });
    if (!started || stopped.status === 0) await rm(root, { recursive: true, force: true });
    else {
      process.stderr.write(
        'PostgreSQL tes gagal dihentikan; periksa instance tes di direktori temporary.\n',
      );
      process.exitCode = 1;
    }
  }
}
