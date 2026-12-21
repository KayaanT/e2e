import type { ProviderId } from './providers.ts';

export const PROVIDER_IDS = ['openai', 'github-copilot', 'opencode-console', 'spacexsi'] as const satisfies readonly ProviderId[];

const PROVIDER_ALIASES: ReadonlyMap<string, ProviderId> = new Map([
  ['spacexai', 'spacexsi'],
  ['grok', 'spacexsi'],
]);

export const PROVIDER_NAMES: readonly string[] = [...PROVIDER_IDS, ...PROVIDER_ALIASES.keys()];

export function canonicalProviderId(id: string): string {
  return PROVIDER_ALIASES.get(id) ?? id;
}
