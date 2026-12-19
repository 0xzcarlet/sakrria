import { cp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Remove stale generated modules after source moves; public entrypoints are rebuilt by tsc.
const root = new URL('../', import.meta.url);
await rm(new URL('dist/', root), { recursive: true, force: true });
const result = spawnSync(
  process.execPath,
  [fileURLToPath(new URL('node_modules/typescript/bin/tsc', root))],
  {
    cwd: fileURLToPath(root),
    stdio: 'inherit',
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

if (result.status === 0)
  await cp(
    new URL('src/modules/catalog/migrations/', root),
    new URL('dist/modules/catalog/migrations/', root),
    { recursive: true },
  );
