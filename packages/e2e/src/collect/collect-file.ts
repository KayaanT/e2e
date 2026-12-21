import type { ActiveConfigContext } from '../config/config-identity.ts';
import { runInLoad } from '../config/esm-hooks.ts';
import { loadModule } from '../config/load.ts';
import { preloadVitestExpectIfNeeded } from '../expect/vitest-expect.ts';
import { collectModule, type ModuleRegistration } from './registry.ts';

const loadKeys = new WeakMap<ModuleRegistration, string>();

export async function collectFile(
  absolutePath: string,
  cacheKey: string,
  redactTitle: (title: string) => string,
  graph?: string,
  activeConfig?: ActiveConfigContext,
): Promise<ModuleRegistration> {
  await preloadVitestExpectIfNeeded();
  let key: string | undefined;
  const registration = await collectModule(
    () => {
      const load = loadModule(absolutePath, cacheKey, graph);
      key = load.key;
      return load.module;
    },
    absolutePath,
    redactTitle,
    activeConfig,
  );
  if (key !== undefined) loadKeys.set(registration, key);
  return registration;
}

export function inLoadOf<T>(registration: ModuleRegistration, work: () => T): T {
  const key = loadKeys.get(registration);
  return key === undefined ? work() : runInLoad(key, work);
}
