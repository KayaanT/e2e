import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const IMPORT_PATH = /^(?:\.{1,2}\/|\/|file:)/i;

export interface Target {
  readonly file: string;
  readonly suffix: string;
}

export function isPathSpecifier(specifier: string, requires: boolean, platform: typeof path = path): boolean {
  if (!requires) return IMPORT_PATH.test(specifier);
  const separators = platform.sep === '\\' ? /^\.{1,2}(?:[\\/]|$)/ : /^\.{1,2}(?:\/|$)/;
  return platform.isAbsolute(specifier) || separators.test(specifier);
}

export function pathTarget(specifier: string, importer: string, requires: boolean, platform: typeof path = path): Target | undefined {
  if (!isPathSpecifier(specifier, requires, platform)) return undefined;
  if (requires) return { file: platform.resolve(platform.dirname(importer), specifier), suffix: '' };
  const windows = platform.sep === '\\';
  const url = new URL(specifier, pathToFileURL(importer, { windows }));
  const suffix = `${url.search}${url.hash}`;
  url.search = '';
  url.hash = '';
  return { file: fileURLToPath(url, { windows }), suffix };
}
