import { createHash } from 'node:crypto';

export function leaseSession(stateDir: string): string {
  return `e2e-lease-${createHash('sha256').update(stateDir).digest('hex').slice(0, 8)}`;
}
