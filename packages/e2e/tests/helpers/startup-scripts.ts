import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const STARTUP_SCRIPTS = {
  'service.cjs': `require('node:fs').appendFileSync('startup.log', process.argv[2] + '\\n');`,
  'server.cjs': `require('node:fs').appendFileSync('startup.log', 'app\\n');
require('node:http').createServer((_request, response) => response.end('ready'))
  .listen(Number(process.argv[2]), '127.0.0.1');`,
} as const;

export function writeStartupScripts(dir: string): void {
  for (const [name, source] of Object.entries(STARTUP_SCRIPTS)) writeFileSync(path.join(dir, name), source);
}

export function startupLog(dir: string): string {
  return readFileSync(path.join(dir, 'startup.log'), 'utf8');
}
