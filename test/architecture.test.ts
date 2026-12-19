import test from 'node:test';
import a from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve('src');
async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const groups = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory()
        ? sources(path)
        : Promise.resolve(path.endsWith('.ts') ? [path] : []);
    }),
  );
  return groups.flat();
}
test('module boundaries keep business logic independent of application and IO adapters; imports stay acyclic', async () => {
  const graph = new Map<string, string[]>();
  for (const path of await sources(root)) {
    const name = relative(root, path);
    const code = await readFile(path, 'utf8');
    const imports = [
      ...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g),
    ].map((m) => m[1]!);
    const dependencies = imports
      .filter((s) => s.startsWith('.'))
      .map((s) => resolve(dirname(path), s.replace(/\.js$/, '.ts')));
    graph.set(path, dependencies);
    if (name.startsWith('modules/')) {
      a.ok(
        !dependencies.some((p) => /^(app|interfaces)\//.test(relative(root, p))),
        `${name} imports a higher layer`,
      );
    }
    const business =
      name.startsWith('modules/novel/') ||
      name.endsWith('.service.ts') ||
      name === 'app/novel-workflow.ts';
    if (business) {
      a.ok(
        !imports.some((s) => /^(node:(fs|child_process|net)|playwright|pg$)/.test(s)),
        `${name} imports IO directly`,
      );
      a.ok(
        !dependencies.some((p) => /(?:filesystem|\.browser\.ts|\/transport\.ts)/.test(p)),
        `${name} imports an adapter`,
      );
    }
    if (name.startsWith('modules/novel/')) {
      a.ok(
        dependencies.every(
          (p) =>
            p.startsWith(join(root, 'modules/novel') + '/') ||
            p.startsWith(join(root, 'shared') + '/'),
        ),
        `${name} depends outside domain/shared`,
      );
    }
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  function visit(path: string) {
    a.ok(
      !active.has(path),
      `Circular dependency: ${[...active, path].map((p) => relative(root, p)).join(' -> ')}`,
    );
    if (visited.has(path)) return;
    active.add(path);
    for (const dependency of graph.get(path) ?? []) visit(dependency);
    active.delete(path);
    visited.add(path);
  }
  for (const path of graph.keys()) visit(path);
});
