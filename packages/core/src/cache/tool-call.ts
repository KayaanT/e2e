import { isDeepStrictEqual } from 'node:util';
import type { JsonValue } from '../types.ts';
import { isReadonlyArray } from '../internal/objects.ts';
import { MAX_TRACE_INPUT_CHARS } from './trace.ts';

const MAX_TRACE_TOOL_INPUT_BYTES = 16 * 1024;

function isParsedJson(value: unknown): value is JsonValue {
  return value !== undefined;
}

function jsonSnapshot(value: unknown): JsonValue | undefined {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  const json: unknown = JSON.parse(text);
  return isParsedJson(json) ? json : undefined;
}

export function* jsonWords(value: JsonValue, { keys }: { readonly keys: boolean }): Generator<string | number> {
  const pending: JsonValue[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string' || typeof next === 'number') {
      yield next;
    } else if (isReadonlyArray(next)) {
      for (const item of next) pending.push(item);
    } else if (next !== null && typeof next === 'object') {
      for (const [key, item] of Object.entries(next)) {
        if (keys) yield key;
        pending.push(item);
      }
    }
  }
}

export function holdsSecret(value: JsonValue, redact: (text: string) => string): boolean {
  for (const word of jsonWords(value, { keys: true })) {
    const text = String(word);
    if (redact(text) !== text) return true;
  }
  return false;
}

function storableInput(input: unknown): JsonValue | undefined {
  const json = jsonSnapshot(input);
  if (json === undefined || !isDeepStrictEqual(input, json) || Buffer.byteLength(JSON.stringify(json), 'utf8') > MAX_TRACE_TOOL_INPUT_BYTES) return undefined;
  for (const word of jsonWords(json, { keys: false })) {
    if (typeof word === 'string' && word.length > MAX_TRACE_INPUT_CHARS) return undefined;
  }
  return json;
}

export function plainToolOutput(value: unknown, redact: (text: string) => string): JsonValue | undefined {
  const json = jsonSnapshot(value === undefined ? null : value);
  return json === undefined || holdsSecret(json, redact) ? undefined : json;
}

export function sanitizeToolInput(value: unknown, redact: (text: string) => string): JsonValue | undefined {
  const input = storableInput(value === undefined ? {} : value);
  return input === undefined || holdsSecret(input, redact) ? undefined : input;
}

export function readToolInputJson(document: unknown): JsonValue | undefined {
  return storableInput(document);
}
