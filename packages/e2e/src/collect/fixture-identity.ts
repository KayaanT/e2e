import type { SourceLocation } from '@e2e-dev/core/lib/internal/source';
import { originalModuleURLSlot } from '../internal/registrar-modules.ts';
import { onBun } from '../internal/runtime.ts';
import { runningModule } from './evaluating-module.ts';

const counts = new WeakMap<object, Map<string, number>>();

export function fixtureIdentities(collection: object | undefined, site: SourceLocation | undefined): (name: string) => string | undefined {
  if (collection === undefined || site === undefined || onBun) return () => undefined;
  const { location, loader } = runningModule();
  if (!loader || location === undefined) return () => undefined;
  const evaluating = originalModuleURLSlot.get(globalThis)?.(location) ?? location;
  const defined = counts.get(collection) ?? new Map<string, number>();
  counts.set(collection, defined);
  return (name) => {
    const base = [evaluating, site.file, site.line, site.column, name].join('\u0000');
    const index = defined.get(base) ?? 0;
    defined.set(base, index + 1);
    return `${base}\u0000${index}`;
  };
}
