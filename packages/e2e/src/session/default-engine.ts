import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveModuleURL } from 'exsolve';
import type { Engine } from '@e2e-dev/core/lib/engine/index';
import { isEngine } from '@e2e-dev/core/lib/engine/results';
import { ConfigurationError, errorMessage, isE2EError } from '@e2e-dev/core/lib/internal/errors';
import { packageVersion } from '@e2e-dev/core/lib/internal/package-version';
import { sessionHints, type SessionGateway } from '../session-tools/surface.ts';

const ENGINE_CONDITIONS = [
  'node',
  'import',
  ...(process.features.require_module ? ['module-sync'] : []),
  ...(import.meta.resolve('#e2e-node-addons') === 'node:fs' ? ['node-addons'] : []),
];

const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:\/[A-Za-z0-9][A-Za-z0-9._~-]*)*$/;
const EXPORT_NAME = /^[A-Za-z_$][\w$]*$/;
const REF_KEYS: ReadonlySet<string> = new Set(['package', 'export', 'options']);
const RUNNER_VERSION = packageVersion(import.meta.url, '../../package.json', '');

export interface FactoryRef {
  readonly package: string;
  readonly export?: string | undefined;
  readonly options?: Readonly<Record<string, unknown>> | undefined;
}

export interface EngineLookup {
  readonly cwd: string;
  readonly enginesDir: string;
  readonly gateway?: SessionGateway | undefined;
}

export function userEnginesDir(): string {
  return path.join(os.homedir(), '.e2e', 'engines');
}

export async function loadEngine(ref: FactoryRef, lookup: EngineLookup): Promise<Engine> {
  const engine = await callFactory(ref, lookup, 'engine');
  if (!isEngine(engine)) {
    throw new ConfigurationError('INVALID_CONFIG', `${describe(ref)} did not return an engine; it must return an Engine with name, version, and platform`);
  }
  return engine;
}

async function callFactory(ref: FactoryRef, lookup: EngineLookup, role: 'engine' | 'option'): Promise<unknown> {
  const gateway = lookup.gateway ?? 'mcp';
  const hints = sessionHints(gateway);
  if (!PACKAGE.test(ref.package) || isBuiltin(ref.package)) {
    throw new ConfigurationError('INVALID_ARGUMENT', `${hints.openName}: engine names an installed package such as "@e2e-dev/web", got ${JSON.stringify(ref.package)}`);
  }
  const name = ref.export ?? 'default';
  if (!EXPORT_NAME.test(name)) {
    throw new ConfigurationError('INVALID_ARGUMENT', `${hints.openName}: export names one export of ${ref.package}, got ${JSON.stringify(name)}`);
  }
  const { entry, sharedPackage } = resolveEntry(ref.package, lookup, role);
  let exports: Record<string, unknown>;
  try {
    exports = (await import(entry)) as Record<string, unknown>;
  } catch (cause) {
    const refresh = sharedPackage === undefined ? '' : `\nRefresh the shared installation with \`${installCommand(lookup.enginesDir, sharedPackage)}\`. Then ${gateway === 'mcp' ? 'restart e2e mcp and call open_session again' : 'run e2e session close --all and retry e2e session open'}.`;
    throw new ConfigurationError('INVALID_CONFIG', `package ${ref.package} (${entry}) failed to load: ${errorMessage(cause)}${refresh}`, { cause });
  }
  const factory = exports[name];
  if (typeof factory !== 'function') {
    const callable = Object.keys(exports).filter((key) => key !== 'default' && typeof exports[key] === 'function');
    const others = callable.length === 0 ? 'it exports no function' : `its functions: ${callable.join(', ')}`;
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${describe(ref)} (${entry}) is not a function, so there is nothing to call; ${others}. Name one with export, or declare the target in an e2e.config.ts`,
    );
  }
  const options = ref.options === undefined ? undefined : await resolveEntries(ref.options, lookup);
  try {
    return await (factory as (options: unknown) => unknown)(options);
  } catch (cause) {
    if (isE2EError(cause)) throw cause;
    throw new ConfigurationError('INVALID_CONFIG', `${describe(ref)} refused its options: ${errorMessage(cause)}`, { cause });
  }
}

async function resolveOptions(value: unknown, lookup: EngineLookup): Promise<unknown> {
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await resolveOptions(item, lookup));
    return items;
  }
  if (typeof value !== 'object' || value === null) return value;
  return isFactoryRef(value) ? callFactory(value, lookup, 'option') : resolveEntries(value, lookup);
}

async function resolveEntries(value: object, lookup: EngineLookup): Promise<Record<string, unknown>> {
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) entries.push([key, await resolveOptions(item, lookup)]);
  return Object.fromEntries(entries);
}

function isFactoryRef(value: object): value is FactoryRef {
  const { package: name, export: exported, options } = value as Record<string, unknown>;
  return (
    typeof name === 'string' &&
    Object.keys(value).every((key) => REF_KEYS.has(key)) &&
    (exported === undefined || typeof exported === 'string') &&
    (options === undefined || (typeof options === 'object' && options !== null && !Array.isArray(options)))
  );
}

function describe(ref: FactoryRef): string {
  return ref.export === undefined ? `the default export of ${ref.package}` : `${ref.package} export ${JSON.stringify(ref.export)}`;
}

function resolveEntry(name: string, lookup: EngineLookup, role: 'engine' | 'option'): { entry: string; sharedPackage: string | undefined } {
  const [first = '', second = ''] = name.split('/');
  const installable = name.startsWith('@') ? `${first}/${second}` : first;
  for (const root of [lookup.cwd, path.dirname(fileURLToPath(import.meta.url)), lookup.enginesDir]) {
    const directory = installedAt(installable, root);
    if (directory === undefined) continue;
    try {
      const entry = resolveModuleURL(name, { from: pathToFileURL(path.join(root, 'package.json')), conditions: ENGINE_CONDITIONS, cache: false });
      const sharedPackage = directory === path.join(lookup.enginesDir, 'node_modules', installable) ? installable : undefined;
      return { entry, sharedPackage };
    } catch (cause) {
      throw new ConfigurationError(
        'INVALID_CONFIG',
        `package ${name} is installed at ${directory} but its entry cannot be resolved (conditions: ${ENGINE_CONDITIONS.join(', ')}): ${errorMessage(cause)}. Check the package's exports and entry files`,
        { cause },
      );
    }
  }
  const read = role === 'engine' ? '' : `an option value with only package, export, and options keys is read as a factory call, and `;
  const gateway = lookup.gateway ?? 'mcp';
  const hints = sessionHints(gateway);
  throw new ConfigurationError(
    'ENGINE_NOT_INSTALLED',
    `${read}package ${name} is not installed in ${lookup.cwd}, beside e2e, or in ${lookup.enginesDir}. Install it once for every project with \`${installCommand(lookup.enginesDir, installable)}\`. Then ${gateway === 'mcp' ? 'call' : 'run'} ${hints.openName} again. If you cannot run it, for example without network access, ask the user to run it`,
  );
}

function installCommand(enginesDir: string, name: string): string {
  const pins = RUNNER_VERSION ? ` e2e@${RUNNER_VERSION} @e2e-dev/core@${RUNNER_VERSION}` : '';
  return `npm install --prefix ${JSON.stringify(enginesDir)} ${name}${pins}`;
}

function installedAt(name: string, root: string): string | undefined {
  for (let directory = root; ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, 'node_modules', name);
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (path.dirname(directory) === directory) return undefined;
  }
}
