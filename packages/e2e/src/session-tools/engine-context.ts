import { CORE_CONTEXT_MEMBERS } from '@e2e-dev/core/lib/run/context';

export function contextMembers(context: unknown): readonly string[] {
  return typeof context === 'object' && context !== null ? Object.keys(context).filter((name) => !CORE_CONTEXT_MEMBERS.has(name)) : [];
}
