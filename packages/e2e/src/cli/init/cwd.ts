import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export function resolveInitBaseDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const npmCommand = env['npm_command'];
  const invokedByExec = npmCommand !== undefined && npmCommand !== ''
    ? npmCommand === 'exec'
    : env['npm_lifecycle_event'] === 'npx';
  if (!invokedByExec) return cwd;
  if (env['npm_config_call'] !== undefined && env['npm_config_call'] !== '') return cwd;
  const initCwd = env['INIT_CWD'];
  if (initCwd === undefined || initCwd === '' || !path.isAbsolute(initCwd)) return cwd;
  try {
    if (!statSync(initCwd).isDirectory()) return cwd;
  } catch {
    return cwd;
  }
  const canonicalCwd = canonicalizePath(cwd);
  const npmPackageJson = env['npm_package_json'];
  if (
    npmPackageJson !== undefined &&
    npmPackageJson !== '' &&
    (!path.isAbsolute(npmPackageJson) || canonicalizePath(npmPackageJson) !== canonicalizePath(path.join(canonicalCwd, 'package.json')))
  ) {
    return cwd;
  }
  const canonicalInit = canonicalizePath(initCwd);
  const relative = path.relative(canonicalCwd, canonicalInit);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return cwd;
  }
  return path.resolve(initCwd);
}

function canonicalizePath(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}
