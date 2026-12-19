import { assert } from '../../shared/errors.js';
export function workerConfiguration(requested = 1, env: NodeJS.ProcessEnv = process.env) {
  const parse = (raw: string, name: string) => {
    assert(/^\d+$/.test(raw), `${name} harus integer positif.`);
    const n = Number(raw);
    assert(Number.isSafeInteger(n) && n >= 1, `${name} harus integer positif yang aman.`);
    return n;
  };
  const maxWorkers = parse(env.CATALOG_MAX_WORKERS ?? '1', 'CATALOG_MAX_WORKERS');
  assert(
    Number.isSafeInteger(requested) && requested >= 1 && requested <= maxWorkers,
    `--workers harus 1 sampai CATALOG_MAX_WORKERS (${maxWorkers}).`,
  );
  const poolMax = parse(env.PGPOOL_MAX ?? '4', 'PGPOOL_MAX');
  assert(
    requested === 1 || poolMax >= requested + 2,
    'PGPOOL_MAX minimal workers + 2 untuk mode paralel.',
  );
  const maxConcurrentRequests = Math.min(
    requested,
    parse(
      env.CATALOG_MAX_CONCURRENT_REQUESTS ?? String(requested),
      'CATALOG_MAX_CONCURRENT_REQUESTS',
    ),
  );
  return { workers: requested, maxWorkers, poolMax, maxConcurrentRequests };
}
