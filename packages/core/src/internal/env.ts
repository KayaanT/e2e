export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value !== undefined && value.trim() !== '' ? value : undefined;
}

export function envFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = envValue(env, name)?.trim().toLowerCase();
  return value !== undefined && value !== '0' && value !== 'false';
}
