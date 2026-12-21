import { setTimeout as delay } from 'node:timers/promises';
import type { DeviceProvider } from '@e2e-dev/mobile';

/**
 * Leases devices from a service that starts an agent-device daemon per
 * session. Replace the three requests with your service's API.
 */
export function hostedDevices(options: { serviceUrl: string; image: string }): DeviceProvider {
  async function stop(id: string, token: string, signal: AbortSignal) {
    const response = await fetch(`${options.serviceUrl}/sessions/${id}/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (!response.ok) throw new Error(`could not stop session ${id}: HTTP ${response.status}`);
  }

  return {
    name: 'hosted-devices',
    async acquire(request) {
      const token = request.env['DEVICE_SERVICE_TOKEN'];
      if (token === undefined || token === '') throw new Error('DEVICE_SERVICE_TOKEN is not set');
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      // If the run is cancelled during creation, we still need the session ID to stop it.
      request.signal.throwIfAborted();
      const created = await fetch(`${options.serviceUrl}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          platform: request.platform,
          image: options.image,
          name: `e2e ${request.runId} ${request.targetName} ${request.slot + 1}/${request.slots}`,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!created.ok) throw new Error(`device service: HTTP ${created.status}`);
      const { id } = (await created.json()) as { id: string };
      try {
        for (;;) {
          request.signal.throwIfAborted();
          const response = await fetch(`${options.serviceUrl}/sessions/${id}`, { headers, signal: request.signal });
          if (!response.ok) throw new Error(`device service: HTTP ${response.status}`);
          const session = (await response.json()) as { status: string; daemonUrl?: string; daemonToken?: string; viewerUrl?: string };
          if (session.status === 'ready' && session.daemonUrl !== undefined) {
            if (session.viewerUrl !== undefined) request.log(`watch at ${session.viewerUrl}`);
            const auth = session.daemonToken === undefined ? {} : { authToken: session.daemonToken };
            return { id, daemon: { baseUrl: session.daemonUrl, ...auth } };
          }
          if (session.status !== 'starting') throw new Error(`device service: session ${id} is ${session.status}`);
          await delay(5_000, undefined, { signal: request.signal });
        }
      } catch (cause) {
        // Until acquire returns a lease, the engine cannot call release for this session.
        await stop(id, token, AbortSignal.timeout(30_000)).catch((cleanup: unknown) => {
          throw new AggregateError([cause, cleanup], `${String(cause)}\n${String(cleanup)}`, { cause });
        });
        throw cause;
      }
    },
    async release(lease, context) {
      await stop(lease.id, context.env['DEVICE_SERVICE_TOKEN'] ?? '', context.signal);
    },
  };
}
