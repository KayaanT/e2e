import { types } from 'node:util';
import { rejectUnknownOptions, TestError, validateJsonValue, type JsonValue } from '@e2e-dev/core/engine';
import { headerProblem } from './protected-app.ts';
import { statPath } from './support.ts';

export interface FulfillDecision {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly contentType?: string;
  readonly json?: JsonValue;
  readonly body?: string | Buffer;
  readonly path?: string;
}

export interface ContinueDecision {
  readonly url?: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly postData?: string;
}

const FULFILL_KEYS = ['status', 'headers', 'contentType', 'json', 'body', 'path'];
const CONTINUE_KEYS = ['url', 'method', 'headers', 'postData'];

export function parseFulfill(
  response: unknown,
  resolvePath: (file: string) => string,
): FulfillDecision {
  const fields = requireOptions('route.fulfill', response, FULFILL_KEYS, false);
  const sources = ['json', 'body', 'path'].filter((key) => fields[key] !== undefined);
  if (sources.length > 1) {
    throw new TestError('INVALID_ARGUMENT', `route.fulfill takes one of json, body, or path; got ${sources.join(' and ')}`);
  }
  const { status, headers, contentType, json, body, path } = fields;
  if (status !== undefined && !(Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599)) {
    throw new TestError('INVALID_ARGUMENT', 'route.fulfill status must be an integer from 100 to 599');
  }
  if (json !== undefined) validateJsonValue(json, 'route.fulfill json');
  const file = path === undefined ? undefined : resolvePath(requireString('route.fulfill', 'path', path, true));
  if (file !== undefined) requireFile(file);
  const replied = requireHeaders('route.fulfill', headers, 'response') ?? {};
  const type = contentType === undefined
    ? Object.entries(replied).find(([name]) => name.toLowerCase() === 'content-type')?.[1]
    : requireString('route.fulfill', 'contentType', contentType, true);
  return {
    status: (status as number | undefined) ?? 200,
    headers: replied,
    ...(type === undefined ? {} : { contentType: type }),
    ...(json === undefined ? {} : { json: json as JsonValue }),
    ...(body === undefined ? {} : { body: requireBody(body) }),
    ...(file === undefined ? {} : { path: file }),
  };
}

export function parseContinue(
  overrides: unknown,
  requestUrl: string,
  resolveUrl: (url: string) => string,
): ContinueDecision {
  const fields = requireOptions('route.continue', overrides, CONTINUE_KEYS, true);
  const { url, method, headers, postData } = fields;
  let target: string | undefined;
  if (url !== undefined) {
    target = resolveUrl(requireString('route.continue', 'url', url, true));
    const from = new URL(requestUrl).protocol;
    const to = new URL(target).protocol;
    if (from !== to) {
      throw new TestError('INVALID_ARGUMENT', `route.continue url must keep the request's ${from} scheme; got ${to}`);
    }
  }
  const replaced = requireHeaders('route.continue', headers, 'request');
  return {
    ...(target === undefined ? {} : { url: target }),
    ...(method === undefined ? {} : { method: requireString('route.continue', 'method', method, true) }),
    ...(replaced === undefined ? {} : { headers: replaced }),
    ...(postData === undefined ? {} : { postData: requireString('route.continue', 'postData', postData, false) }),
  };
}

export function requireNoArguments(api: string, args: readonly unknown[]): void {
  if (args.some((arg) => arg !== undefined)) {
    throw new TestError('INVALID_ARGUMENT', `${api}() takes no arguments`);
  }
}

function requireOptions(
  api: string,
  value: unknown,
  allowed: readonly string[],
  optional: boolean,
): Record<string, unknown> {
  if (value === undefined) {
    if (optional) return {};
    throw new TestError('INVALID_ARGUMENT', `${api} takes an options object`);
  }
  rejectUnknownOptions(api, value as object, allowed);
  return value as Record<string, unknown>;
}

function requireString(api: string, key: string, value: unknown, nonempty: boolean): string {
  if (typeof value !== 'string' || (nonempty && value.length === 0)) {
    throw new TestError('INVALID_ARGUMENT', `${api} ${key} must be a ${nonempty ? 'nonempty ' : ''}string`);
  }
  return value;
}

function requireHeaders(api: string, value: unknown, kind: 'request' | 'response'): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TestError('INVALID_ARGUMENT', `${api} headers must map names to string values`);
  }
  const headers: [string, string][] = [];
  for (const [name, entry] of Object.entries(value)) {
    if (entry === undefined && kind === 'request') continue;
    if (typeof entry !== 'string') throw new TestError('INVALID_ARGUMENT', `${api} ${headerProblem(name, entry)}`);
    const lines = kind === 'response' && name.toLowerCase() === 'set-cookie' ? entry.split('\n') : [entry];
    for (const line of lines) {
      const problem = headerProblem(name, line);
      if (problem !== undefined) throw new TestError('INVALID_ARGUMENT', `${api} ${problem}`);
    }
    headers.push([name, entry]);
  }
  return Object.fromEntries(headers);
}

function requireBody(value: unknown): string | Buffer {
  if (typeof value === 'string') return value;
  if (types.isUint8Array(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new TestError('INVALID_ARGUMENT', 'route.fulfill body must be a string, Buffer, or Uint8Array');
}

function requireFile(file: string): void {
  const stats = statPath(file);
  if (stats instanceof Error || !stats.isFile()) {
    throw new TestError('INVALID_ARGUMENT', `route.fulfill path is not a readable file: ${file}`);
  }
}
