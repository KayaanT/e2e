import { createHash } from 'node:crypto';
import { isTypedArray } from 'node:util/types';
import type { Span } from '@opentelemetry/sdk-trace';
import type { ContentPart, ToolSet } from 'ai';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type ToolView = { path: string[]; note: string; length: number; digest: string };
type ToolViews = (id: string) => ToolView[] | undefined;

export function setTraceField<T>(fields: Map<string, T>, name: string, value: T): void {
  let unique = name;
  for (let n = 2; fields.has(unique); n++) unique = `${name} (${n})`;
  fields.set(unique, value);
}

export function redactedNumber(value: number, redact: (text: string) => string): number | string {
  const text = String(value);
  const redacted = redact(text);
  return redacted === text ? value : redacted;
}

const DIGEST_CHUNK = 64 * 1024;

function viewDigest(values: Record<number, unknown>, length: number): string {
  const digest = createHash('sha256');
  let chunk = '[';
  for (let i = 0; i < length; i++) {
    const value = values[i];
    if (i > 0) chunk += ',';
    chunk += typeof value === 'number' && Number.isFinite(value) ? String(value) : 'null';
    if (chunk.length >= DIGEST_CHUNK) {
      digest.update(chunk);
      chunk = '';
    }
  }
  return digest.update(chunk + ']').digest('hex');
}

export function readableFile<T>(part: T): T | { type: 'text'; text: string } {
  const file = traceObject(part);
  if (file?.['type'] !== 'file') return part;
  const data = traceObject(file['data']);
  if (data?.['type'] === 'text' && typeof data['text'] === 'string') return { type: 'text', text: data['text'] };
  if (data?.['type'] === 'reference' && isRecord(data['reference'])) {
    return { type: 'text', text: Object.entries(data['reference']).map(([provider, id]) => `${provider}: ${String(id)}`).join(', ') };
  }
  return part;
}

export function traceInput<T extends { type: string }>(part: T): T {
  return part.type === 'tool-call' && 'input' in part ? { ...part, input: jsonData(part.input) } : part;
}

function promptPart<T extends { type: string }>(part: T): T {
  if (part.type !== 'tool-result' || !('output' in part)) return traceInput(part);
  const output = traceObject(part.output);
  if (output?.['type'] !== 'content' || !Array.isArray(output['value'])) return part;
  return { ...part, output: { ...output, value: output['value'].map(toolOutputPart) } };
}

export function promptMessages<T extends { content: string | { type: string }[] }>(input: T[]): T[] {
  return input.map(message => typeof message.content === 'string'
    ? message
    : { ...message, content: message.content.map(part => readableFile(promptPart(part))) });
}

function toolOutputPart(part: unknown): unknown {
  const record = traceObject(part);
  switch (record?.['type']) {
    case 'image':
      return { ...record, image: omitInlineData(record['image']) };
    case 'file':
    case 'reasoning-file': {
      const data = traceObject(record['data']);
      if (data?.['type'] === 'data') return { ...record, data: { ...data, data: omitInlineData(data['data']) } };
      if (data?.['type'] === 'url') return { ...record, data: { ...data, url: omitDataUrl(data['url']) } };
      return { ...record, data: omitInlineData(record['data']) };
    }
    case 'image-data':
    case 'file-data':
      return { ...record, data: omitInlineData(record['data']) };
    case 'image-url':
    case 'file-url':
      return { ...record, url: omitDataUrl(record['url']) };
    default:
      return part;
  }
}

function traceObject(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function omitInlineData(value: unknown): unknown {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return binaryNote(value.byteLength);
  if (value instanceof URL) return omitDataUrl(value.href);
  if (typeof value !== 'string') return value;
  let encoded = value;
  if (/^data:/i.test(value)) {
    const comma = value.indexOf(',');
    if (comma < 0) return '[content omitted]';
    encoded = value.slice(comma + 1);
    if (!/;base64$/i.test(value.slice(0, comma))) return binaryNote(Buffer.byteLength(encoded.replaceAll(/%[\da-f]{2}/gi, 'x')));
  } else if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
    return value;
  }
  return binaryNote(Buffer.byteLength(encoded.replaceAll(/\s/g, ''), 'base64'));
}

function omitDataUrl(value: unknown): unknown {
  const url = value instanceof URL ? value.href : value;
  return typeof url === 'string' && /^data:/i.test(url) ? omitInlineData(url) : url;
}

export function traceSource(source: Extract<ContentPart<ToolSet>, { type: 'source' }>) {
  const { sourceType, id, title } = source;
  return sourceType === 'url'
    ? { sourceType, id, title, url: omitDataUrl(source.url) }
    : { sourceType, id, title, mediaType: source.mediaType, filename: source.filename };
}

function binaryNote(bytes: number): string {
  return `[binary ${bytes} bytes omitted]`;
}

function serializedBufferBytes(value: unknown): number | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('data')) return undefined;
  const own = (holder: object, key: PropertyKey): unknown => Object.getOwnPropertyDescriptor(holder, key)?.value;
  const data = own(value, 'data');
  if (own(value, 'type') !== 'Buffer' || !Array.isArray(data)) return undefined;
  for (let index = 0; index < data.length; index += 1) {
    const byte = own(data, index);
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) return undefined;
  }
  return data.length;
}

function stringify(
  value: unknown,
  redact: (text: string) => string = text => text,
  views?: ToolView[],
): string {
  const parents = views && new WeakMap<object, { holder: object; key: string }>();
  return JSON.stringify(value, function (this: object, key: string, current: unknown) {
    if (current instanceof ArrayBuffer || ArrayBuffer.isView(current)) {
      const note = binaryNote(current.byteLength);
      if (parents && views && isTypedArray(current) && typeof current[0] === 'number') {
        const path = [key];
        for (let parent = parents.get(this); parent; parent = parents.get(parent.holder)) path.push(parent.key);
        path.pop();
        views.push({ path: path.toReversed(), note, length: current.length, digest: viewDigest(current, current.length) });
      }
      return note;
    }
    const serialized = serializedBufferBytes(current);
    if (serialized !== undefined) return binaryNote(serialized);
    if (typeof current === 'string') return redact(current);
    if (typeof current === 'number') return redactedNumber(current, redact);
    if (typeof current === 'bigint') return redact(current.toString());
    if (current !== null && typeof current === 'object' && !Array.isArray(current)) {
      const fields = new Map<string, unknown>();
      for (const [field, entry] of Object.entries(current)) setTraceField(fields, redact(field), entry);
      current = Object.fromEntries(fields);
    }
    if (current !== null && typeof current === 'object') parents?.set(current, { holder: this, key });
    return current;
  });
}

function omitView(part: Record<string, unknown>, { path, note, length, digest }: ToolView): void {
  let holder: object = part;
  let key = 'response';
  for (const field of path) {
    const child: unknown = Object.getOwnPropertyDescriptor(holder, key)?.value;
    if (child === null || typeof child !== 'object') return;
    holder = child;
    key = field;
  }
  const copy: unknown = Object.getOwnPropertyDescriptor(holder, key)?.value;
  if (!isRecord(copy)) return;
  const keys = Object.keys(copy);
  if (keys.length !== length) return;
  if (!keys.every((field, i) => field === String(i) && (typeof copy[field] === 'number' || copy[field] === null))) return;
  if (viewDigest(copy, length) === digest) Reflect.set(holder, key, note);
}

function messagePart(part: unknown, views?: ToolViews): unknown {
  const record = traceObject(part);
  if (record?.['type'] === 'blob') return { ...record, content: omitInlineData(record['content']) };
  if (record?.['type'] === 'uri') return { ...record, uri: omitDataUrl(record['uri']) };
  if (record?.['type'] === 'tool_call_response') {
    const id = record['id'];
    if (views && typeof id === 'string') for (const view of views(id) ?? []) omitView(record, view);
  }
  return part;
}

function messages(value: unknown, views?: ToolViews): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((message: unknown) => {
    const record = traceObject(message);
    return record === undefined || !Array.isArray(record['parts'])
      ? message
      : { ...record, parts: record['parts'].map(part => messagePart(part, views)) };
  });
}

function decisionState(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((part: unknown) => {
    const record = traceObject(part);
    if (record?.['type'] !== 'file') return part;
    return { ...record, data: omitInlineData(record['data']) };
  });
}

const WITHOUT_MEDIA: ReadonlyMap<string, typeof messages> = new Map([
  ['gen_ai.input.messages', messages],
  ['gen_ai.output.messages', messages],
  ['ai.decision.state', decisionState],
]);

export function omitSpanMedia(span: Span, views?: ToolViews): void {
  for (const [key, omit] of WITHOUT_MEDIA) {
    const text = span.attributes[key];
    if (typeof text !== 'string') continue;
    try {
      span.setAttribute(key, JSON.stringify(omit(JSON.parse(text), views)));
    } catch {
      span.setAttribute(key, '"[content omitted]"');
    }
  }
}

const JSON_ATTRIBUTES = new Set([
  ...WITHOUT_MEDIA.keys(),
  'gen_ai.system_instructions', 'gen_ai.tool.definitions', 'gen_ai.tool.call.arguments', 'gen_ai.tool.call.result',
  'ai.response.providerMetadata', 'ai.response.sources', 'ai.response.usage', 'ai.prompt.toolChoice', 'ai.decision.questions', 'ai.decision.answers',
]);

export function redactedContent(key: string, text: string, redact: (text: string) => string): string | undefined {
  if (!JSON_ATTRIBUTES.has(key)) return undefined;
  try {
    return stringify(JSON.parse(text), redact);
  } catch {
    return '"[content omitted]"';
  }
}

export function jsonData(value: unknown, views?: ToolView[]): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(stringify(value, undefined, views)) as unknown;
  } catch {
    return '[not serializable]';
  }
}
