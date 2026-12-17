import test from 'node:test';
import a from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { temp } from './helpers.js';
const invoke = (args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: resolve('.'),
    encoding: 'utf8',
  });
test('CLI help, input/config codes, extension run reaches connector without permission records, local import works offline', async (t) => {
  const root = await temp(t);
  a.equal(invoke(['--help']).status, 0);
  a.equal(invoke(['run', 'https://localhost/', '--data-dir', root]).status, 2);
  const blocked = invoke([
    'run',
    'https://sakuranovel.id/series/synthetic/',
    '--browser',
    'extension',
    '--data-dir',
    root,
  ]);
  a.equal(blocked.status, 2);
  a.match(blocked.stderr, /Native host belum disiapkan/);
  a.doesNotMatch(blocked.stderr, /Izin belum terbukti/);
  a.equal(
    invoke([
      'run',
      'https://sakuranovel.id/series/synthetic/',
      '--delay-ms',
      '10',
      '--data-dir',
      root,
    ]).status,
    2,
  );
  const imported = invoke([
    'import',
    'examples/manifest-local.json',
    '--data-dir',
    root,
    '-o',
    join(root, 'example.epub'),
  ]);
  a.equal(imported.status, 0, imported.stderr);
  a.match(imported.stdout, /\[DONE\]/);
  const again = invoke([
    'import',
    'examples/manifest-local.json',
    '--data-dir',
    root,
    '-o',
    join(root, 'example.epub'),
  ]);
  a.equal(again.status, 2);
});
