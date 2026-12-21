import type { FrameworkManifest } from '../frameworks.ts';

export const DEV_SCRIPT = 'dev';

export function declares(manifest: FrameworkManifest, name: string): boolean {
  return manifest.dependencies?.[name] !== undefined || manifest.devDependencies?.[name] !== undefined;
}

const RUNNERS = new Set(['concurrently', 'sh', 'bash']);

export function commandsOf(script: string): string[][] {
  return script.split(/&&|\|\||[;&|]/u).map(words);
}

function words(command: string): string[] {
  return command.split(/\s+/u).map((word) => word.replace(/^["']|["']$/gu, '')).filter((word) => word !== '');
}

export function fixedPort(value: string): number | undefined {
  if (!/^\d+$/u.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65_535 ? port : undefined;
}

export function launchedCommands(script: string): string[][] {
  const commands: string[][] = [];
  for (const part of script.split(/&&|\|\||[;&|]/u)) {
    const outer: string[] = [];
    for (const match of part.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)) {
      const quoted = match[1] ?? match[2];
      if (quoted === undefined) outer.push(match[3] ?? '');
      else if (RUNNERS.has(launched(outer)[0] ?? '')) commands.push(launched(quoted.split(/\s+/u).filter((word) => word !== '')));
      else outer.push(quoted);
    }
    commands.push(launched(outer));
  }
  return commands.filter((command) => command.length > 0);
}

function launched(command: string[]): string[] {
  let start = 0;
  for (;;) {
    const word = command[start];
    const wrapper = word === 'npx' || word === 'bunx' || word === 'yarn' || word === 'cross-env';
    if (wrapper || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(word ?? '')) start += 1;
    else if ((word === 'pnpm' || word === 'npm') && command[start + 1] === 'exec') start += 2;
    else return command.slice(start);
  }
}
