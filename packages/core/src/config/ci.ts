import { envFlag } from '../internal/env.ts';

export function isCiMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return envFlag(env, 'CI');
}
