import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { envValue } from './env.ts';
import { isRecord } from './json.ts';

export const EXPO_TOKEN = 'EXPO_TOKEN';

export type ExpoCredentials = { readonly accessToken: string } | { readonly sessionSecret: string };

export async function expoCredentials(env: Readonly<Record<string, string | undefined>>): Promise<ExpoCredentials | undefined> {
  const accessToken = envValue(env, EXPO_TOKEN);
  if (accessToken !== undefined) return { accessToken };
  const path = stateJsonPath(env);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`could not read the eas-cli login at ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    throw new Error(`the eas-cli login at ${path} is not valid JSON; run \`eas login\` again, or set ${EXPO_TOKEN}`);
  }
  const auth = isRecord(state) ? state['auth'] : undefined;
  const sessionSecret = isRecord(auth) ? auth['sessionSecret'] : undefined;
  return typeof sessionSecret === 'string' && sessionSecret.trim() !== '' ? { sessionSecret: sessionSecret.trim() } : undefined;
}

function stateJsonPath(env: Readonly<Record<string, string | undefined>>): string {
  const home = envValue(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ?? homedir();
  return join(home, '.expo', 'state.json');
}
