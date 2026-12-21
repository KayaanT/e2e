import { Console } from 'node:console';
import { readFileSync, realpathSync } from 'node:fs';
import nodeModule from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPathSpecifier } from './specifiers.ts';
import { projectView } from './tsconfig.ts';

type ScanLoader = 'js' | 'jsx' | 'ts' | 'tsx';

interface BunApi {
  readonly Transpiler: new (options: { readonly loader: ScanLoader }) => {
    scanImports(code: string): readonly { readonly path: string }[];
  };
  resolveSync(specifier: string, directory: string): string;
}

const SCANNED: Readonly<Record<string, ScanLoader>> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
  '.js': 'jsx',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
};

const INSTALLED = /[\\/]node_modules[\\/]/;

const bunRequire = nodeModule.createRequire(import.meta.url);

let graph: { readonly name: string; readonly loaded: Set<string> } | undefined;

let pending: Promise<unknown> = Promise.resolve();

Object.assign(console, new Console({ stdout: process.stdout, stderr: process.stderr }));

function bun(): BunApi {
  return Reflect.get(globalThis, 'Bun') as BunApi;
}

export function importFreshOnBun(absolutePath: string, graphName: string | undefined): Promise<unknown> {
  const load = pending.then(() => loadFresh(absolutePath, graphName));
  pending = load.catch(() => undefined);
  return load;
}

async function loadFresh(absolutePath: string, graphName: string | undefined): Promise<unknown> {
  const entry = realPath(absolutePath);
  if (graphName !== undefined && graph?.name !== graphName) graph = { name: graphName, loaded: new Set() };
  const loaded = graphName === undefined ? undefined : graph?.loaded;
  const fresh = loaded === undefined ? [entry] : unloadedModules(entry, loaded);
  for (const id of fresh) delete bunRequire.cache[id];
  const module: unknown = await import(pathToFileURL(entry).href);
  if (loaded !== undefined) for (const id of fresh) loaded.add(id);
  return module;
}

function unloadedModules(entry: string, loaded: ReadonlySet<string>): Set<string> {
  const fresh = new Set<string>();
  const queue = [entry];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (fresh.has(id) || (id !== entry && loaded.has(id))) continue;
    fresh.add(id);
    queue.push(...projectImports(id));
  }
  return fresh;
}

function projectImports(id: string): string[] {
  const file = id.split('?')[0]!;
  const loader = SCANNED[path.extname(file)];
  if (loader === undefined) return [];
  let imports: readonly { readonly path: string }[];
  try {
    imports = new (bun().Transpiler)({ loader }).scanImports(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  return imports.flatMap(({ path: specifier }) => projectModule(specifier, file) ?? []);
}

function projectModule(specifier: string, importer: string): string | undefined {
  let resolved: string;
  try {
    resolved = bun().resolveSync(specifier, path.dirname(importer));
  } catch {
    return undefined;
  }
  const file = resolved.split('?')[0]!;
  if (!path.isAbsolute(file) || INSTALLED.test(file) || path.extname(file) === '.node') return undefined;
  if (isPathSpecifier(specifier, false) || isPathSpecifier(specifier, true) || specifier.startsWith('#')) return resolved;
  return isAlias(specifier, importer, resolved) ? resolved : undefined;
}

function isAlias(specifier: string, importer: string, resolved: string): boolean {
  return (projectView(null).tsconfigFor(importer)?.paths?.(specifier) ?? []).some((candidate) => {
    try {
      return bun().resolveSync(candidate, path.dirname(importer)) === resolved;
    } catch {
      return false;
    }
  });
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
