import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, realpathSync } from 'node:fs';
import nodeModule, { type LoadHookSync, type ResolveHookContext, type ResolveHookSync } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { InfrastructureError } from '@e2e-dev/core/lib/internal/errors';
import { onBun, unsupportedRuntimeMessage } from '../internal/runtime.ts';
import { realmSlot } from '@e2e-dev/core/lib/internal/realm-slot';
import { originalModuleURLSlot, registrarModuleSlot } from '../internal/registrar-modules.ts';
import { compiledSource, HOOKED_REQUIRE_KEY, IMPLIED_EXTENSIONS, isProjectFile, writtenCandidates, type CompiledSource } from './compiled-files.ts';
import { isPathSpecifier, pathTarget, type Target } from './specifiers.ts';
import { projectView, ProjectView } from './tsconfig.ts';
import { compileTypeScript } from './typescript.ts';

type Resolution = ReturnType<ResolveHookSync>;
type NextResolve = Parameters<ResolveHookSync>[2];

const URL_SCHEME = /^[a-z][\d+.a-z-]*:/i;
const GRAPH_PARAM = 'e2e-graph';
const FRESH_PARAM = 'e2e';
const importers = new Map<string, Set<string>>();
const registrars = new Set<string>();
const firstLoads = new Map<string, string>();
interface FreshnessState {
  readonly atWork: AsyncLocalStorage<string>;
  readonly keys: Set<string>;
  readonly graphs: Set<string>;
  sequence: number;
}

const freshnessSlot = realmSlot<FreshnessState>('e2e.typescript-loader-freshness.v1');
const freshness = freshnessSlot.get(globalThis) ?? {
  atWork: new AsyncLocalStorage<string>(),
  keys: new Set<string>(),
  graphs: new Set<string>(),
  sequence: 0,
};
freshnessSlot.set(globalThis, freshness);
const { atWork, keys, graphs } = freshness;

interface LoadingConfigScope {
  readonly key: string;
  resolvedUrl: string | undefined;
}

interface LoadedConfigState {
  readonly loading: AsyncLocalStorage<LoadingConfigScope>;
  readonly byFile: Map<string, string>;
  readonly basenames: Set<string>;
}

const MAX_LOADED_CONFIGS = 64;
const loadedConfigsSlot = realmSlot<LoadedConfigState>('e2e.typescript-loader-configs.v1');
const loadedConfigs = loadedConfigsSlot.get(globalThis) ?? {
  loading: new AsyncLocalStorage<LoadingConfigScope>(),
  byFile: new Map<string, string>(),
  basenames: new Set<string>(),
};
loadedConfigsSlot.set(globalThis, loadedConfigs);

export function nextFreshLoadSequence(): number {
  freshness.sequence += 1;
  return freshness.sequence;
}

export function runInLoad<T>(key: string, work: () => T): T {
  return atWork.run(key, work);
}

function addRegistrar(file: string): void {
  if (registrars.has(file)) return;
  registrars.add(file);
  for (const importer of importers.get(file) ?? []) addRegistrar(importer);
}

function inFreshLoad(parentURL: string | undefined, resolution: Resolution, key: string | undefined): Resolution {
  if (parentURL?.startsWith('file:') !== true || !resolution.url.startsWith('file:')) return resolution;
  const parent = new URL(parentURL);
  const child = new URL(resolution.url);
  if (!isProjectFile(parent) || !isProjectFile(child)) return resolution;
  const [parentFile, childFile] = [fileURLToPath(parent), fileURLToPath(child)];
  let known = importers.get(childFile);
  if (known === undefined) importers.set(childFile, (known = new Set()));
  known.add(parentFile);
  if (registrars.has(childFile)) addRegistrar(parentFile);
  if (key === undefined) return resolution;
  if (!firstLoads.has(childFile)) firstLoads.set(childFile, key);
  if (!registrars.has(childFile) || firstLoads.get(childFile) === key || writtenIn(resolution.url)?.key !== undefined) return resolution;
  return { ...resolution, url: appendQuery(child, FRESH_PARAM, key) };
}

function appendQuery(url: URL, name: string, value: string): string {
  const fragment = url.href.indexOf('#');
  const end = fragment === -1 ? url.href.length : fragment;
  const beforeHash = url.href.slice(0, end);
  const separator = beforeHash.includes('?') ? '&' : '?';
  return `${beforeHash}${separator}${new URLSearchParams([[name, value]])}${url.href.slice(end)}`;
}

type Reach = 'path' | 'own-imports' | 'package';

function reach(specifier: string): Reach {
  if (isPathSpecifier(specifier, false)) return 'path';
  return specifier.startsWith('#') ? 'own-imports' : 'package';
}

export function importFreshModule(absolutePath: string, key: string, graph: string | undefined): Promise<unknown> {
  const url = pathToFileURL(absolutePath);
  url.searchParams.set(FRESH_PARAM, key);
  keys.add(key);
  if (graph !== undefined) {
    url.searchParams.set(GRAPH_PARAM, graph);
    graphs.add(graph);
  }
  return atWork.run(key, () => import(url.href));
}

function realFileOrSame(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

export function importFreshConfigModule(
  absolutePath: string,
  key: string,
  graph: string | undefined,
): { readonly module: Promise<unknown>; readonly commit: () => void } {
  const fallbackUrl = pathToFileURL(absolutePath);
  fallbackUrl.searchParams.set(FRESH_PARAM, key);
  if (graph !== undefined) fallbackUrl.searchParams.set(GRAPH_PARAM, graph);
  const scope: LoadingConfigScope = { key, resolvedUrl: undefined };
  const module = loadedConfigs.loading.run(scope, () => importFreshModule(absolutePath, key, graph));
  const commit = (): void => {
    const resolvedUrl = scope.resolvedUrl ?? fallbackUrl.href;
    const realFile = realFileOrSame(absolutePath);
    const cacheKey = `${realFile}\0${graph ?? ''}`;
    loadedConfigs.byFile.delete(cacheKey);
    loadedConfigs.byFile.set(cacheKey, resolvedUrl);
    loadedConfigs.basenames.add(path.basename(absolutePath));
    loadedConfigs.basenames.add(path.basename(realFile));
    while (loadedConfigs.byFile.size > MAX_LOADED_CONFIGS) {
      const oldest = loadedConfigs.byFile.keys().next().value;
      if (oldest === undefined) break;
      loadedConfigs.byFile.delete(oldest);
    }
  };
  return { module, commit };
}

function reuseLoadedConfig(specifier: string, parentURL: string | undefined, graph: string | null, resolution: Resolution): Resolution {
  const scope = loadedConfigs.loading.getStore();
  if (scope !== undefined) {
    if (resolution.url.startsWith('file:') && writtenIn(resolution.url)?.key === scope.key) {
      scope.resolvedUrl = resolution.url;
    }
    return resolution;
  }
  if (atWork.getStore() === undefined || loadedConfigs.byFile.size === 0 || parentURL?.startsWith('file:') !== true || !resolution.url.startsWith('file:')) return resolution;
  if (specifier.includes('?') || specifier.indexOf('#', 1) !== -1) return resolution;
  const child = new URL(resolution.url);
  const childFile = fileURLToPath(child);
  if (!loadedConfigs.basenames.has(path.basename(childFile))) return resolution;
  const parent = new URL(parentURL);
  if (!isProjectFile(parent) || !isProjectFile(child)) return resolution;
  const cachedUrl = loadedConfigs.byFile.get(`${realFileOrSame(childFile)}\0${graph ?? ''}`);
  return cachedUrl === undefined ? resolution : { ...resolution, url: cachedUrl };
}

function firstFile(candidates: readonly string[], view: ProjectView): string | undefined {
  return candidates.find((candidate) => view.isFile(candidate));
}

function swappedFile(target: string, view: ProjectView): string | undefined {
  const extension = path.extname(target);
  const stem = target.slice(0, target.length - extension.length);
  return firstFile(writtenCandidates(extension).map((candidate) => `${stem}${candidate}`), view);
}

function directoryMain(directory: string, view: ProjectView): string | undefined {
  const manifest = path.join(directory, 'package.json');
  if (!view.isFile(manifest)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifest, 'utf8'));
  } catch {
    return undefined;
  }
  const main = typeof parsed === 'object' && parsed !== null && 'main' in parsed ? parsed.main : undefined;
  return typeof main === 'string' && main !== '' ? path.resolve(directory, main) : undefined;
}

function typeScriptFile(target: string, view: ProjectView): string | undefined {
  if (writtenCandidates(path.extname(target)).length > 0) return swappedFile(target, view);
  if (view.isFile(target)) return target;
  const implied = firstFile(IMPLIED_EXTENSIONS.map((extension) => `${target}${extension}`), view);
  if (implied !== undefined) return implied;
  const main = directoryMain(target, view);
  const fromMain = main === undefined || main === target ? undefined : typeScriptFile(main, view);
  return fromMain ?? firstFile(IMPLIED_EXTENSIONS.map((extension) => `${path.join(target, 'index')}${extension}`), view);
}

function typeScriptTarget(specifier: string, importer: CompiledSource, requiring: boolean, view: ProjectView): Target | undefined {
  const byPath = pathTarget(specifier, importer.file, requiring);
  if (byPath !== undefined) {
    const file = typeScriptFile(byPath.file, view);
    return file === undefined || file === byPath.file ? undefined : { file, suffix: byPath.suffix };
  }
  if (!importer.project || specifier.startsWith('#') || URL_SCHEME.test(specifier) || nodeModule.isBuiltin(specifier)) return undefined;
  for (const candidate of view.tsconfigFor(importer.file)?.paths?.(specifier) ?? []) {
    const file = typeScriptFile(candidate, view);
    if (file !== undefined) return { file, suffix: '' };
  }
  return undefined;
}

export function aliasedFile(specifier: string, file: string): string | undefined {
  const importer = compiledSource(pathToFileURL(file).href);
  if (importer === undefined || isPathSpecifier(specifier, false)) return undefined;
  return typeScriptTarget(specifier, importer, false, new ProjectView(false))?.file;
}

function requires(context: Pick<ResolveHookContext, 'conditions'>): boolean {
  return context.conditions.includes('require');
}

function targetSpecifier(target: Target, context: ResolveHookContext): string {
  return requires(context) ? target.file : `${pathToFileURL(target.file).href}${target.suffix}`;
}

function withFormat(resolution: Resolution): Resolution {
  const format = compiledSource(resolution.url)?.kind.format;
  return format === undefined || resolution.format === format ? resolution : { ...resolution, format };
}

function inGraph(how: Reach, graph: string | null, resolution: Resolution): Resolution {
  if (graph === null || how === 'package' || !resolution.url.startsWith('file:')) return resolution;
  const file = new URL(resolution.url);
  if (!isProjectFile(file) || writtenIn(resolution.url)?.graph !== undefined) return resolution;
  return { ...resolution, url: appendQuery(file, GRAPH_PARAM, graph) };
}

function typeScriptFileFor(missing: URL, view: ProjectView): string | undefined {
  const target = fileURLToPath(missing);
  const file = typeScriptFile(target, view);
  return file === undefined || file === target ? undefined : `${pathToFileURL(file).href}${missing.search}${missing.hash}`;
}

const UNRESOLVED_TARGET: ReadonlySet<unknown> = new Set(['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT']);

function resolveExport(request: string, context: ResolveHookContext, nextResolve: NextResolve, view: ProjectView): Resolution {
  let resolution: Resolution;
  try {
    resolution = nextResolve(request, context);
  } catch (error) {
    const { code, url } = error as { code?: unknown; url?: unknown };
    const file = UNRESOLVED_TARGET.has(code) && typeof url === 'string' && url.startsWith('file:') ? typeScriptFileFor(new URL(url), view) : undefined;
    if (file === undefined) throw error;
    return nextResolve(file, context);
  }
  if (!resolution.url.startsWith('file:')) return resolution;
  const target = new URL(resolution.url);
  const file = view.isFile(fileURLToPath(target)) ? undefined : typeScriptFileFor(target, view);
  return file === undefined ? resolution : nextResolve(requires(context) ? fileURLToPath(file) : file, context);
}

interface Written {
  readonly key: string | undefined;
  readonly graph: string | undefined;
  readonly original: string;
}

function loaderParameter(parameter: string): { readonly name: string; readonly value: string } | undefined {
  if (!parameter.includes('=')) return undefined;
  const encoded = parameter.startsWith('?') ? `%3F${parameter.slice(1)}` : parameter;
  const [name, value] = [...new URLSearchParams(encoded)][0] ?? [];
  if (name === FRESH_PARAM && value !== undefined && keys.has(value)) return { name, value };
  if (name === GRAPH_PARAM && value !== undefined && graphs.has(value)) return { name, value };
  return undefined;
}

function writtenIn(url: string | undefined): Written | undefined {
  if (url === undefined) return undefined;
  const hashAt = url.indexOf('#');
  const end = hashAt === -1 ? url.length : hashAt;
  const queryAt = url.indexOf('?');
  if (queryAt === -1 || queryAt > end) return undefined;
  const kept: { readonly separator: '?' | '&'; readonly parameter: string }[] = [];
  let key: string | undefined;
  let graph: string | undefined;
  for (const parameter of url.slice(queryAt + 1, end).split('&')) {
    const exact = loaderParameter(parameter);
    if (exact !== undefined) {
      if (exact.name === FRESH_PARAM) key = exact.value;
      else graph = exact.value;
      continue;
    }
    const extraQueryAt = parameter.indexOf('?');
    const head = extraQueryAt > 0 ? loaderParameter(parameter.slice(0, extraQueryAt)) : undefined;
    if (head !== undefined) {
      if (head.name === FRESH_PARAM) key = head.value;
      else graph = head.value;
      kept.push({ separator: '?', parameter: parameter.slice(extraQueryAt + 1) });
      continue;
    }
    kept.push({ separator: '&', parameter });
  }
  if (key === undefined && graph === undefined) return undefined;
  const query = kept.map((entry, index) => `${index === 0 ? '?' : entry.separator}${entry.parameter}`).join('');
  return { key, graph, original: `${url.slice(0, queryAt)}${query}${url.slice(end)}` };
}

export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
  const importer = compiledSource(context.parentURL);
  const parent = writtenIn(context.parentURL);
  const graph = parent?.graph ?? null;
  const view = importer === undefined ? undefined : projectView(graph);
  const target = importer === undefined || view === undefined ? undefined : typeScriptTarget(specifier, importer, requires(context), view);
  const how: Reach = target === undefined ? reach(specifier) : 'path';
  const request = target === undefined ? specifier : targetSpecifier(target, context);
  const resolution = withFormat(
    view !== undefined && how !== 'path' ? resolveExport(request, context, nextResolve, view) : nextResolve(request, context),
  );
  if (requires(context)) return resolution;
  const reused = reuseLoadedConfig(specifier, context.parentURL, graph, resolution);
  if (reused !== resolution) return reused;
  return inFreshLoad(context.parentURL, inGraph(how, graph, resolution), parent?.key ?? atWork.getStore());
};

export const load: LoadHookSync = (url, context, nextLoad) => {
  const source = compiledSource(url);
  if (source !== undefined) {
    const { format } = source.kind;
    const loaded = nextLoad(url, { ...context, format });
    const compilerOptions = source.project ? (projectView(writtenIn(url)?.graph ?? null).tsconfigFor(source.file)?.compilerOptions ?? {}) : {};
    return { format, source: compileTypeScript(source.file, text(loaded.source, source.file), source.kind, compilerOptions), shortCircuit: true };
  }
  if (url.startsWith('file:') && path.extname(new URL(url).pathname) === '.json' && !requires(context) && context.importAttributes?.type === undefined) {
    const loaded = nextLoad(url, { ...context, format: 'json', importAttributes: { ...context.importAttributes, type: 'json' } });
    return { format: 'module', source: `export default JSON.parse(${JSON.stringify(text(loaded.source, fileURLToPath(url)))});\n`, shortCircuit: true };
  }
  return nextLoad(url, context);
};

function text(source: ReturnType<LoadHookSync>['source'], file: string): string {
  if (source === undefined || source === null) return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return typeof source === 'string' ? source.replace(/^\uFEFF/, '') : new TextDecoder().decode(source);
}

function hookedRequire(filename: string): NodeJS.Require {
  const base = nodeModule.createRequire(filename);
  const parentURL = pathToFileURL(filename).href;
  const resolveRequest = (request: string, options?: { paths?: string[] }): string => {
    const { url } = resolve(request, { conditions: ['require', 'node'], importAttributes: {}, parentURL }, (next) => {
      const resolved = base.resolve(next, options);
      return { url: nodeModule.isBuiltin(resolved) ? resolved : pathToFileURL(resolved).href };
    });
    return url.startsWith('file:') ? fileURLToPath(url) : url;
  };
  const hooked = ((request: string): unknown => base(request)) as NodeJS.Require;
  return Object.assign(hooked, base, { resolve: Object.assign(resolveRequest, { paths: base.resolve.paths }) });
}

const registration = realmSlot<true>('e2e.typescript-loader.v1');
const hookedRequireSlot = realmSlot<(filename: string) => NodeJS.Require>(HOOKED_REQUIRE_KEY);

export function registerLoader(): void {
  if (registration.get(globalThis) === true) return;
  const unsupported = unsupportedRuntimeMessage();
  if (unsupported !== undefined) throw new InfrastructureError('NODE_UNSUPPORTED', unsupported);
  if (!onBun) {
    nodeModule.registerHooks({ resolve, load });
    registrarModuleSlot.set(globalThis, addRegistrar);
    originalModuleURLSlot.set(globalThis, (url) => writtenIn(url)?.original);
    hookedRequireSlot.set(globalThis, hookedRequire);
    process.setSourceMapsEnabled(true);
  }
  registration.set(globalThis, true);
}
