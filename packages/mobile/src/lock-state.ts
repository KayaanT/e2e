import { isAgentDeviceError, normalizeAgentDeviceError } from 'agent-device';
import { EngineError } from '@e2e-dev/core/engine';
import type { DeviceSelection } from './bindings.ts';
import { message } from './errors.ts';
import type { AgentDeviceClient } from './options.ts';

const PRE_STATUS_REFUSAL = 'lock-screen requires exactly one action: lock, unlock.';

export async function readLocked(client: AgentDeviceClient, selection: DeviceSelection): Promise<boolean> {
  let result: Awaited<ReturnType<AgentDeviceClient['command']['lockScreen']>>;
  try {
    result = await client.command.lockScreen({ ...selection, action: 'status' });
  } catch (cause) {
    if (isPreStatusRefusal(cause)) {
      throw new EngineError('UNSUPPORTED_CAPABILITY', `context.isLocked failed: ${message(cause)}`, {
        retryable: false,
        cause,
      });
    }
    throw cause;
  }
  const state = typeof result === 'object' && result !== null ? (result as { readonly state?: unknown }).state : undefined;
  if (state === 'locked') return true;
  if (state === 'unlocked') return false;
  throw new EngineError(
    'ENGINE_FAILURE',
    state === undefined
      ? 'context.isLocked failed: agent-device reported no lock state'
      : `context.isLocked failed: agent-device reported unexpected lock state ${JSON.stringify(state)}`,
    { retryable: false },
  );
}

function isPreStatusRefusal(cause: unknown): boolean {
  if (!isAgentDeviceError(cause)) return false;
  const normalized = normalizeAgentDeviceError(cause);
  return normalized.code === 'INVALID_ARGS' && normalized.message.trim() === PRE_STATUS_REFUSAL;
}
