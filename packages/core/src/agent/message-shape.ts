import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';

const PROVIDER_KEYS = new Set(['providerOptions', 'providerMetadata']);

export function shapeOf(message: ModelMessage): string {
  const json = JSON.stringify(message, function (this: Record<string, unknown>, key: string, value: unknown) {
    if (PROVIDER_KEYS.has(key)) return undefined;
    const raw = this[key];
    if (raw instanceof ArrayBuffer) return `<bytes ${sha256(new Uint8Array(raw))}>`;
    return raw instanceof Uint8Array ? `<bytes ${sha256(raw)}>` : value;
  });
  return sha256(json);
}

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
