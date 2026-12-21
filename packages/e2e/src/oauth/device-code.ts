import { z } from 'zod';
import { OAuthError, describeResponse, readJsonBody, vendorText } from './errors.ts';
import { parseTokens, positiveSeconds, postForm, type TokenResponse } from './token-endpoint.ts';
import type { OAuthLoginCallbacks } from './types.ts';

export interface DeviceAuthorization {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export type DevicePoll<T> =
  | { readonly status: 'granted'; readonly value: T }
  | { readonly status: 'pending' }
  | { readonly status: 'slow_down'; readonly intervalSeconds?: number }
  | { readonly status: 'denied' }
  | { readonly status: 'expired' };

export interface DeviceFlowOptions<T> {
  start(signal: AbortSignal | undefined): Promise<DeviceAuthorization>;
  poll(authorization: DeviceAuthorization, signal: AbortSignal | undefined): Promise<DevicePoll<T>>;
  instructions?(authorization: DeviceAuthorization): string;
  readonly callbacks: OAuthLoginCallbacks;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
}

const DEFAULT_INTERVAL_S = 5;
const MIN_INTERVAL_MS = 1_000;
const SLOW_DOWN_INCREMENT_MS = 5_000;
const DEFAULT_EXPIRES_S = 15 * 60;

export async function runDeviceFlow<T>(options: DeviceFlowOptions<T>): Promise<T> {
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const { callbacks } = options;
  throwIfCancelled(callbacks.signal);
  let authorization: DeviceAuthorization;
  try {
    authorization = await options.start(callbacks.signal);
  } catch (cause) {
    throwIfCancelled(callbacks.signal);
    throw cause;
  }
  throwIfCancelled(callbacks.signal);
  callbacks.onAuth({
    url: authorization.verificationUriComplete ?? authorization.verificationUri,
    userCode: authorization.userCode,
    instructions:
      options.instructions?.(authorization) ??
      `Open ${authorization.verificationUri} on any device and enter the code ${authorization.userCode}.`,
  });

  const deadline = now() + positiveSeconds(authorization.expiresIn, DEFAULT_EXPIRES_S) * 1000;
  let intervalMs = Math.max(positiveSeconds(authorization.interval, DEFAULT_INTERVAL_S) * 1000, MIN_INTERVAL_MS);
  while (now() < deadline) {
    await sleep(Math.min(intervalMs, Math.max(0, deadline - now())), callbacks.signal);
    let result: DevicePoll<T>;
    try {
      result = await options.poll(authorization, callbacks.signal);
    } catch (cause) {
      throwIfCancelled(callbacks.signal);
      throw cause;
    }
    throwIfCancelled(callbacks.signal);
    switch (result.status) {
      case 'granted':
        return result.value;
      case 'pending':
        continue;
      case 'slow_down':
        intervalMs =
          result.intervalSeconds !== undefined && result.intervalSeconds > 0
            ? result.intervalSeconds * 1000
            : intervalMs + SLOW_DOWN_INCREMENT_MS;
        continue;
      case 'denied':
        throw new OAuthError('CANCELLED', 'the authorization was denied');
      case 'expired':
        throw new OAuthError('TIMEOUT', 'the device code expired before the login finished; run the login again');
    }
  }
  throw new OAuthError('TIMEOUT', 'the device code expired before the login finished; run the login again');
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new OAuthError('CANCELLED', 'the login was cancelled');
}

const DeviceCodeSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  verification_uri_complete: z.string().optional().catch(undefined),
  expires_in: z.unknown().optional(),
  interval: z.unknown().optional(),
});

const DevicePollErrorSchema = z
  .object({
    error: z.string().optional().catch(undefined),
    error_description: z.string().optional().catch(undefined),
    interval: z.number().optional().catch(undefined),
  })
  .catch({});

export interface Rfc8628Options {
  readonly vendor: string;
  readonly deviceCodeUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly request: Record<string, string>;
  readonly callbacks: OAuthLoginCallbacks;
}

export function rfc8628Flow(options: Rfc8628Options): Promise<TokenResponse> {
  const { vendor, clientId, callbacks } = options;
  return runDeviceFlow<TokenResponse>({
    callbacks,
    async start(signal) {
      const response = await postForm(options.deviceCodeUrl, { client_id: clientId, ...options.request }, signal);
      if (!response.ok) throw new OAuthError('FLOW_FAILED', `${vendor} device login could not start: ${await describeResponse(response)}`);
      const device = await readJsonBody(response, DeviceCodeSchema, `the ${vendor} device code response`, 'is missing fields');
      return {
        deviceCode: device.device_code,
        userCode: device.user_code,
        verificationUri: device.verification_uri,
        ...(device.verification_uri_complete === undefined ? {} : { verificationUriComplete: device.verification_uri_complete }),
        expiresIn: Number(device.expires_in),
        interval: Number(device.interval),
      };
    },
    async poll(authorization, signal) {
      const response = await postForm(
        options.tokenUrl,
        { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: authorization.deviceCode },
        signal,
      );
      const body: unknown = await response.json().catch(() => undefined);
      const tokens = parseTokens(body);
      if (tokens !== undefined) return { status: 'granted', value: tokens };
      const { error, error_description, interval } = DevicePollErrorSchema.parse(body);
      switch (error) {
        case 'authorization_pending':
          return { status: 'pending' };
        case 'slow_down':
          return interval === undefined ? { status: 'slow_down' } : { status: 'slow_down', intervalSeconds: interval };
        case 'access_denied':
        case 'authorization_denied':
          return { status: 'denied' };
        case 'expired_token':
          return { status: 'expired' };
        default: {
          const reason = error_description ?? error;
          throw new OAuthError('FLOW_FAILED', `${vendor} device login failed: ${reason === undefined ? response.status : vendorText(reason)}`);
        }
      }
    },
  });
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new OAuthError('CANCELLED', 'the login was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(new OAuthError('CANCELLED', 'the login was cancelled'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
