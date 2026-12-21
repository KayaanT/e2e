import { realmSlot } from '@e2e-dev/core/lib/internal/realm-slot';

export const registrarModuleSlot = realmSlot<(file: string) => void>('e2e.registrar-module.v1');

export const originalModuleURLSlot = realmSlot<(url: string) => string | undefined>('e2e.original-module-url.v1');
