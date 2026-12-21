export const DEFAULT_PROJECT = 'e2e';

export function defaultSessionName({ runId, targetName, slot }: { readonly runId: string; readonly targetName: string; readonly slot: number }): string {
  return `e2e-${runId}-${targetName}-${slot + 1}`;
}
