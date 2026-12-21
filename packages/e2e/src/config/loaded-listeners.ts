import type { E2EConfig } from '../run-types.ts';

type ConfigLoadedListener = (config: E2EConfig, configPath: string) => void;

const loadedListeners = new Set<ConfigLoadedListener>();

export function onConfigLoaded(listener: ConfigLoadedListener): () => void {
  loadedListeners.add(listener);
  return () => void loadedListeners.delete(listener);
}

export function notifyConfigLoaded(config: E2EConfig, configPath: string): void {
  for (const listener of loadedListeners) listener(config, configPath);
}
