import { createAgentDeviceClient } from 'agent-device';
import type { DriverBinding } from './driver.ts';
import { leaseSession } from './session.ts';

export async function startHeartbeat(binding: DriverBinding, log: (line: string) => void): Promise<() => Promise<void>> {
  const { stateDir, leaseId } = binding.client;
  if (!stateDir || !leaseId) throw new Error('Limrun driver returned no agent-device state directory or lease id');
  const client = createAgentDeviceClient({ ...binding.client, session: leaseSession(stateDir), daemonBaseUrl: '', daemonAuthToken: '', daemonTransport: 'auto' });
  const controller = new AbortController();
  const beat = () => client.leases.heartbeat({ leaseId, ttlMs: 60_000, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
  await beat();
  let pending: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout;
  const schedule = () => {
    timer = setTimeout(() => {
      pending = beat().then(() => {}, (error: unknown) => {
        if (!controller.signal.aborted) log(`driver lease renewal failed: ${error instanceof Error ? error.message : String(error)}`);
      }).finally(() => { if (!controller.signal.aborted) schedule(); });
    }, 20_000);
    timer.unref();
  };
  schedule();
  return async () => {
    controller.abort();
    clearTimeout(timer);
    await pending;
  };
}
