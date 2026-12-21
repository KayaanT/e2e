import { readFileSync } from 'node:fs';
import path from 'node:path';

export function hookLog(name: string): { lines(): string[] } {
  const logPath = path.join('/tmp', `e2e-${name}-${Date.now()}.log`);
  process.env['HOOK_LOG'] = logPath;
  return { lines: () => readFileSync(logPath, 'utf8').trim().split('\n') };
}

export const LOG_MODULE = `import { appendFileSync } from 'node:fs';
export const log = (entry: string) => appendFileSync(process.env.HOOK_LOG!, entry + '\\n');
`;
