import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { ResolvedTarget } from '../config/resolve.ts';
import { ConfigurationError } from '../internal/errors.ts';
import { canonicalDigest, canonicalJson } from '../internal/ids.ts';
import { snapshotJsonOptions } from '../internal/json-value.ts';
import { isRecord, obj } from '../internal/objects.ts';
import { redactOpeningError } from './redact-opening.ts';
import type { SavedSecrets } from './secrecy.ts';

export interface SessionIdentity {
  readonly targetId: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly platform: string;
  readonly appIdentity: string;
}

export function targetIdentity(target: ResolvedTarget): SessionIdentity {
  return {
    targetId: target.name,
    engineName: target.engine.name,
    engineVersion: target.engine.version,
    platform: target.platform,
    appIdentity: canonicalDigest(obj({ identity: target.app.identity, environment: target.app.environment })),
  };
}

export function replayIdentity(target: ResolvedTarget, options?: object): SessionIdentity {
  const identity = targetIdentity(target);
  try {
    const resolved = target.engine.replayProfile ? target.engine.replayProfile(options) : options;
    if (resolved === undefined) return identity;
    if (!isRecord(resolved)) throw new ConfigurationError('INVALID_CONFIG', 'replayProfile() must return a plain object or undefined');
    const profile = snapshotJsonOptions(resolved, 'replayProfile()');
    if (!Object.keys(profile).length) return identity;
    return { ...identity, appIdentity: canonicalDigest({ app: identity.appIdentity, profile }) };
  } catch (cause) {
    throw redactOpeningError(cause);
  }
}

export interface SealedState {
  algorithm: 'A256GCM';
  iv: string;
  tag: string;
  ciphertext: string;
}

interface SessionPayload {
  data: string;
  secrets: [string, string][];
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

export function sealSessionPayload<Envelope extends Record<string, unknown>>(
  envelope: Envelope,
  data: Uint8Array,
  secrets: SavedSecrets,
  key: Buffer,
): Envelope & { secrecy: { names: string[] }; state: SealedState } {
  const iv = randomBytes(IV_BYTES);
  const unsealed = {
    ...envelope,
    secrecy: { names: [...new Set(secrets.map(([secretName]) => secretName))] },
    state: {
      algorithm: 'A256GCM' as const,
      iv: iv.toString('base64'),
    },
  };
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(canonicalJson(unsealed), 'utf8'));
  const payload: SessionPayload = { data: Buffer.from(data).toString('base64'), secrets: secrets.map(([secretName, value]) => [secretName, value]) };
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
  return {
    ...unsealed,
    state: {
      ...unsealed.state,
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    },
  };
}

export function openSessionPayload(
  envelope: { readonly state: SealedState },
  key: Buffer,
  messages: { readonly authFailed: string; readonly invalidPayload: string },
): SessionPayload {
  const { tag, ciphertext, ...aadState } = envelope.state;
  let plaintext: string;
  try {
    const aad = Buffer.from(canonicalJson({ ...envelope, state: aadState }), 'utf8');
    if (![envelope.state.iv, tag, ciphertext].every((field: unknown) => typeof field === 'string')) throw new TypeError('the IV, tag, and ciphertext must be strings');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.state.iv, 'base64'), { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
  } catch (cause) {
    throw new ConfigurationError('SESSION_INVALID', messages.authFailed, { cause });
  }
  return parseSessionPayload(plaintext, messages.invalidPayload);
}

export function payloadData(payload: SessionPayload): Blob {
  return new Blob([Buffer.from(payload.data, 'base64')]);
}

function parseSessionPayload(text: string, invalidMessage: string): SessionPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigurationError('SESSION_INVALID', invalidMessage);
  }
  if (!isSessionPayload(parsed)) throw new ConfigurationError('SESSION_INVALID', invalidMessage);
  return parsed;
}

function isSessionPayload(value: unknown): value is SessionPayload {
  if (!isRecord(value) || typeof value['data'] !== 'string') return false;
  const secrets = value['secrets'];
  return Array.isArray(secrets) && secrets.every(
    (entry) => Array.isArray(entry) && entry.length === 2 && entry.every((part) => typeof part === 'string'),
  );
}
