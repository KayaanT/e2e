import path from 'node:path';
import { ensureElectronBinary, resolveExecutable } from '../../src/executable.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');

export function electronBinary(): string {
  return resolveExecutable(packageRoot, undefined, process.env);
}

export function launchEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE' && key !== 'NODE_OPTIONS') env[key] = value;
  return env;
}

export default async function setup(): Promise<void> {
  await ensureElectronBinary(packageRoot, undefined, process.env, (line) => console.log(line), new AbortController().signal);
}
