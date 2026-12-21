import { debuglog } from 'node:util';
import { redactError } from '@e2e-dev/core/lib/run/secrecy';

const SECTION_PRINTS: Readonly<Record<string, string>> = {
  child_process: 'the environment of every process e2e starts',
  net: 'the headers of requests made with node:http',
};

function nodePrints(section: string): boolean {
  return debuglog(section).enabled === true;
}

export function nodeDebugWarning(value: string | undefined, prints: (section: string) => boolean = nodePrints): string | undefined {
  const on = Object.keys(SECTION_PRINTS).filter(prints);
  if (on.length === 0) return undefined;
  const cause = value === undefined ? 'NODE_DEBUG, as this process started with it,' : `NODE_DEBUG=${value}`;
  return `e2e: ${cause} makes Node print ${on.map((section) => SECTION_PRINTS[section]).join(' and ')}; in output e2e writes, its secrets and the provider keys it knows are redacted there, and every other token or password is printed as it is, so start without NODE_DEBUG unless you are debugging with it`;
}

let warned = false;

export function warnOfNodeDebug(prints: (section: string) => boolean = nodePrints): void {
  if (warned) return;
  warned = true;
  const warning = nodeDebugWarning(process.env['NODE_DEBUG'], prints);
  if (warning !== undefined) process.stderr.write(`${redactError(warning)}\n`);
}
