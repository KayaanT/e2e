import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppFiles {
  readonly reported: string | undefined;
  readonly declared: string | undefined;
  readonly firstDocument: string;
  readonly projectRoot: string;
}

export function appDirectory({ reported, declared, firstDocument, projectRoot }: AppFiles): string | undefined {
  if (declared !== undefined && !/\.asar$/i.test(declared) && statSync(declared, { throwIfNoEntry: false })?.isFile() === true) return canonical(packageOf(declared, projectRoot) ?? path.dirname(declared));
  if (reported !== undefined && reported !== '') return canonical(reported);
  if (declared !== undefined) return canonical(statSync(declared, { throwIfNoEntry: false })?.isDirectory() === true ? declared : path.dirname(declared));
  const file = localFile(firstDocument);
  if (file === undefined) return undefined;
  const archive = /^(.*?\.asar)(?:[\\/]|$)/.exec(file)?.[1];
  return canonical(archive ?? path.dirname(file));
}

export function outsideApp(location: string, directory: string | undefined): string | undefined {
  if (!URL.canParse(location) || new URL(location).protocol !== 'file:') return undefined;
  const file = localFile(location);
  const shown = `file://${new URL(location).pathname}`;
  if (file === undefined || directory === undefined) return `the window shows a local file, ${shown}, and the app's own directory is not known, so it is not read`;
  const relative = path.relative(directory, canonical(file));
  const inside = relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  return inside ? undefined : `the window left the app's directory for ${shown}, a local file outside it, so it is not read`;
}

function packageOf(file: string, projectRoot: string): string | undefined {
  const top = path.resolve(projectRoot);
  for (let directory = path.dirname(path.resolve(file)); ; directory = path.dirname(directory)) {
    const relative = path.relative(top, directory);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined;
    const manifest = path.join(directory, 'package.json');
    if (existsSync(manifest) && !onlyModuleType(manifest)) return directory;
    if (relative === '') return undefined;
  }
}

function onlyModuleType(manifest: string): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && Object.keys(parsed).join() === 'type';
  } catch {
    return false;
  }
}

function localFile(location: string): string | undefined {
  try {
    return fileURLToPath(location);
  } catch {
    return undefined;
  }
}

function canonical(file: string): string {
  const rest: string[] = [];
  let at = path.resolve(file);
  for (;;) {
    try {
      return path.join(realpathSync(at), ...rest);
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(file);
      rest.unshift(path.basename(at));
      at = parent;
    }
  }
}
