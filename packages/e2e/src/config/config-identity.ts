import { realmSlot } from '@e2e-dev/core/lib/internal/realm-slot';

export interface ActiveConfigContext {
  readonly configPath: string | undefined;
  readonly projectRoot: string;
}

const configSourcesSlot = realmSlot<WeakMap<object, string>>('e2e.config-sources.v1');
const configSources = configSourcesSlot.get(globalThis) ?? new WeakMap<object, string>();
configSourcesSlot.set(globalThis, configSources);

export function recordConfigSource(config: object, filePath: string): void {
  configSources.set(config, filePath);
}

export function configSourceOf(config: object): string | undefined {
  return configSources.get(config);
}
