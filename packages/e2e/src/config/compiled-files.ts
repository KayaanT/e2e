import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ModuleFormat = 'module' | 'commonjs';

export interface CompiledExtension {
  readonly lang: 'ts' | 'tsx' | 'jsx';
  readonly format: ModuleFormat;
}

const COMPILED: Readonly<Record<string, CompiledExtension>> = {
  '.ts': { lang: 'ts', format: 'module' },
  '.tsx': { lang: 'tsx', format: 'module' },
  '.jsx': { lang: 'jsx', format: 'module' },
  '.mts': { lang: 'ts', format: 'module' },
  '.cts': { lang: 'ts', format: 'commonjs' },
};

const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.js', '.jsx'],
  '.jsx': ['.tsx', '.ts', '.jsx', '.js'],
  '.mjs': ['.mts', '.mjs'],
  '.cjs': ['.cts', '.cjs'],
};

const INSTALLED = /\/node_modules\//;

export function isProjectFile(url: URL): boolean {
  return url.protocol === 'file:' && !INSTALLED.test(url.pathname);
}

export interface CompiledSource {
  readonly file: string;
  readonly kind: CompiledExtension;
  readonly project: boolean;
}

export function compiledSource(url: string | undefined): CompiledSource | undefined {
  if (url?.startsWith('file:') !== true) return undefined;
  const parsed = new URL(url);
  const kind = COMPILED[path.extname(parsed.pathname)];
  return kind === undefined ? undefined : { file: fileURLToPath(parsed), kind, project: isProjectFile(parsed) };
}

export function writtenCandidates(extension: string): readonly string[] {
  return WRITTEN[extension] ?? [];
}

export const IMPLIED_EXTENSIONS: readonly string[] = [...writtenCandidates('.js'), '.json'];

export const HOOKED_REQUIRE_KEY = 'e2e.hooked-require.v1';
