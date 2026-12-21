import { validateHeaderName, validateHeaderValue } from 'node:http';
import { Readable } from 'node:stream';
import { ReadableStream, type ReadableStreamDefaultReader } from 'node:stream/web';
import { isArrayBuffer, isUint8Array } from 'node:util/types';
import { ConfigurationError, errorMessage, messageWithCauses, TestError, withCallerCause } from '@e2e-dev/core/lib/internal/errors';
import { validateJsonValue } from '@e2e-dev/core/lib/internal/json-value';
import { isPlainObject, rejectUnknownOptions } from '@e2e-dev/core/lib/internal/options';
import { MAX_TIMER_MS, stepTimeout, withAbort, withScopedBudget } from '@e2e-dev/core/lib/internal/time';
import type { NormalizedBaseUrl } from '@e2e-dev/core/lib/internal/urls';
import { isSecret } from '@e2e-dev/core/lib/secrets';
import type { APIRequest, APIRequestError, APIRequestFetchOptions, APIRequestOptions } from '@e2e-dev/core/lib/types';
import type { ClientEnvironment } from '@e2e-dev/core/lib/run/client';

export interface RequestWiring {
  readonly environment: Pick<ClientEnvironment, 'steps' | 'budget'> & { readonly target: Pick<ClientEnvironment['target'], 'app'> };
  readonly lifetime: AbortSignal;
  readonly actionTimeout: () => number;
}

export function createRequest(wiring: RequestWiring): APIRequest {
  const call = (method: string) => (url: string, options?: APIRequestOptions) =>
    send(wiring, `request.${method.toLowerCase()}`, () => method, url, options);
  return {
    fetch: (url, options) => send(wiring, 'request.fetch', () => methodOf(options), url, options),
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
    head: call('HEAD'),
  };
}

type Prepared = { readonly label: string } & (
  | { readonly url: URL; readonly init: RequestInit; readonly timeoutMs: number | undefined; readonly signal: AbortSignal | undefined }
  | { readonly refused: unknown }
);

function send(
  wiring: RequestWiring,
  api: string,
  readMethod: () => string,
  input: unknown,
  options: APIRequestOptions | undefined,
): Promise<Response> {
  const { environment } = wiring;
  const prepared = prepare(api, readMethod, input, options, environment.target.app.base);
  const step = environment.steps.run('resource', api, prepared.label, () => {
    if ('refused' in prepared) return Promise.reject(prepared.refused);
    const { url, init, label, signal: caller } = prepared;
    const timeoutMs = prepared.timeoutMs ?? wiring.actionTimeout();
    const { signal } = environment.budget;
    return withAbort(
      () => withScopedBudget(
        timeoutMs,
        signal,
        () => new RequestFailure('timeout', `${label} exceeded its timeout of ${timeoutMs}ms`),
        (scoped) => exchange(url, init, label, scoped, wiring.lifetime, caller),
      ),
      signal,
      () => new TestError('CANCELLED', `${label} cancelled`),
    );
  });
  if ('init' in prepared && prepared.init.body instanceof GuardedUpload) {
    const upload = prepared.init.body;
    return step.catch((cause: unknown) => {
      upload.cancel();
      throw cause;
    });
  }
  return step;
}

function prepare(
  api: string,
  readMethod: () => string,
  input: unknown,
  options: APIRequestOptions | undefined,
  base: NormalizedBaseUrl | undefined,
): Prepared {
  let label = '';
  let upload: GuardedUpload | undefined;
  try {
    const raw = options?.body;
    if (isUploadStream(raw)) upload = new GuardedUpload(raw);
    const method = readMethod();
    const url = requestUrl(input, base);
    label = `${method} ${shownUrl(url, base)}`;
    upload?.claim();
    const init = requestInit(api, method, url, options, upload ?? raw);
    return {
      label,
      url: withParams(url, options?.params),
      init,
      timeoutMs: requestTimeout(options?.timeout, api),
      signal: requestSignal(options?.signal),
    };
  } catch (refused) {
    upload?.cancel();
    return { label, refused };
  }
}

function requestTimeout(timeout: unknown, api: string): number | undefined {
  const own = stepTimeout(timeout, api);
  if (own !== undefined && own !== Number.POSITIVE_INFINITY && own > MAX_TIMER_MS) {
    throw new TestError('INVALID_ARGUMENT', `${api} timeout must be at most ${MAX_TIMER_MS} milliseconds, got ${own}`);
  }
  return own;
}

function requestSignal(signal: unknown): AbortSignal | undefined {
  if (signal === undefined) return undefined;
  if (!(signal instanceof AbortSignal)) throw new TestError('INVALID_ARGUMENT', 'request: signal must be an AbortSignal');
  return signal;
}

class RequestFailure extends TestError implements APIRequestError {
  declare readonly code: 'ACTION_FAILED';
  readonly kind: APIRequestError['kind'];

  constructor(kind: APIRequestError['kind'], message: string, cause?: unknown) {
    super('ACTION_FAILED', message, { cause });
    this.kind = kind;
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const bodySignals = new WeakMap<AbortSignal, AbortSignal>();

function bodySignal(caller: AbortSignal): AbortSignal {
  const existing = bodySignals.get(caller);
  if (existing !== undefined) return existing;
  const controller = new AbortController();
  const abort = (): void => controller.abort(withCallerCause(new DOMException('The operation was aborted', 'AbortError'), caller.reason));
  const source = AbortSignal.any([caller]);
  if (source.aborted) abort();
  else source.addEventListener('abort', abort, { once: true });
  bodySignals.set(caller, controller.signal);
  return controller.signal;
}

async function exchange(
  url: URL,
  init: RequestInit,
  label: string,
  scoped: AbortSignal,
  lifetime: AbortSignal,
  caller: AbortSignal | undefined,
): Promise<Response> {
  const upload = init.body instanceof GuardedUpload ? init.body : undefined;
  const untilHeaders = new AbortController();
  const cancel = (): void => untilHeaders.abort(scoped.reason);
  scoped.addEventListener('abort', cancel, { once: true });
  if (scoped.aborted) cancel();
  let response: Response;
  try {
    const signals = [lifetime, untilHeaders.signal];
    if (caller !== undefined) signals.push(bodySignal(caller));
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    upload?.watch(signal);
    const prepared = init.body instanceof FormData ? await encodedForm(init, init.body, signal) : init;
    const sent = { ...prepared, signal };
    if (init.redirect === 'error' && !init.integrity) sent.redirect = 'manual';
    response = await fetch(url, sent);
  } catch (cause) {
    upload?.cancel();
    if (scoped.aborted) throw cause;
    if (caller?.aborted === true) {
      throw withCallerCause(new RequestFailure('aborted', `${label} was aborted by its signal`), caller.reason);
    }
    if (upload?.failure !== undefined) {
      const message = upload.invalidChunk ? `${label} failed: ${INVALID_UPLOAD_CHUNK}` : `${label} failed during a streamed upload`;
      throw withCallerCause(new RequestFailure('network', message), upload.failure.cause);
    }
    const reason = cause instanceof TypeError ? cause.cause : undefined;
    if (init.redirect === 'error' && init.integrity && reason instanceof Error && reason.message === 'unexpected redirect') {
      throw new RequestFailure('redirect', `${label} refused a redirect`);
    }
    throw new RequestFailure('network', `${label} failed: ${networkReason(cause)}`, cause);
  } finally {
    scoped.removeEventListener('abort', cancel);
  }
  if (init.redirect === 'error' && REDIRECT_STATUSES.has(response.status)) {
    upload?.cancel();
    void response.body?.cancel().catch(() => undefined);
    throw new RequestFailure('redirect', `${label} refused a redirect (HTTP ${response.status})`);
  }
  return safeResponse(response, label);
}

async function encodedForm(init: RequestInit, form: FormData, signal: AbortSignal): Promise<RequestInit> {
  const encoded = new Response(form);
  const headers = new Headers(init.headers);
  const type = encoded.headers.get('content-type');
  if (type !== null) headers.set('content-type', type);
  const stream = encoded.body!.pipeThrough(new TransformStream(), { signal });
  return { ...init, headers, body: await new Response(stream).blob() };
}

function networkReason(cause: unknown): string {
  return cause instanceof Error ? messageWithCauses(cause) : errorMessage(cause);
}

const NORMALIZED_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT']);

function methodOf(options: APIRequestFetchOptions | undefined): string {
  const method = options?.method;
  if (method === undefined) return 'GET';
  if (typeof method !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(method)) {
    throw new TestError('INVALID_ARGUMENT', 'request.fetch: method must be an HTTP method name, such as "GET"');
  }
  const upper = method.toUpperCase();
  if (UNSENDABLE_METHODS.has(upper)) {
    throw new TestError('INVALID_ARGUMENT', `request.fetch: ${upper} is not supported; CONNECT, TRACE, and TRACK cannot be sent`);
  }
  return NORMALIZED_METHODS.has(upper) ? upper : method;
}

const UNSENDABLE_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK']);

const OVERWRITTEN_HEADERS = new Set(['content-length', 'host', 'sec-fetch-mode']);

const UNSENDABLE_HEADERS = new Set(['expect', 'keep-alive', 'transfer-encoding', 'upgrade']);

const CONNECTION_VALUES = new Set(['close', 'keep-alive']);

const REDIRECT_MODES = new Set<RequestRedirect>(['follow', 'manual', 'error']);

function requestUrl(input: unknown, base: NormalizedBaseUrl | undefined): URL {
  if (typeof input !== 'string' || input === '') {
    throw new TestError('INVALID_ARGUMENT', 'request: url must be a non-empty string, a path or an absolute http(s) URL');
  }
  if (base === undefined && !/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    throw new ConfigurationError(
      'APP_URL_REQUIRED',
      'request: a path needs an app URL to resolve against; the target declares no app.url, so pass an absolute URL',
    );
  }
  let url: URL;
  try {
    url = new URL(input, base?.href);
  } catch {
    throw new ConfigurationError('POLICY_DENIED', 'request: malformed URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new TestError('INVALID_ARGUMENT', 'request: a URL must not contain credentials; send them in headers');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigurationError('POLICY_DENIED', 'request: a URL must be a path or an absolute http(s) URL');
  }
  return url;
}

function shownUrl(url: URL, base: NormalizedBaseUrl | undefined): string {
  return url.origin === base?.origin ? url.pathname : `${url.origin}${url.pathname}`;
}

function withParams(url: URL, params: unknown): URL {
  if (params === undefined) return url;
  const query = typeof params === 'string' ? params.replace(/^\?/, '') : encodedParams(params);
  if (/^[\t\r\n]*$/.test(query)) return url;
  const sent = new URL(url);
  const separator = url.search === '' || url.search.endsWith('&') ? '' : '&';
  sent.search = `${url.search || '?'}${separator}${query}`;
  return sent;
}

function encodedParams(params: unknown): string {
  if (isSecret(params)) throw new ConfigurationError('POLICY_DENIED', 'request: params must not be a Secret');
  if (!(params instanceof URLSearchParams) && !isPlainObject(params)) {
    throw new TestError('INVALID_ARGUMENT', 'request: params must be an object of names to string, number, or boolean values, a URLSearchParams, or a query string');
  }
  const added = new URLSearchParams();
  for (const [name, value] of params instanceof URLSearchParams ? params : Object.entries(params)) {
    if (isSecret(value)) throw new ConfigurationError('POLICY_DENIED', 'request: params must not contain a Secret');
    if (typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) {
      throw new TestError('INVALID_ARGUMENT', `request: param "${name}" must be a string, a finite number, or a boolean`);
    }
    added.append(name, String(value));
  }
  return added.toString();
}

const FETCH_OPTIONS = ['duplex', 'referrer', 'referrerPolicy', 'cache', 'integrity', 'keepalive', 'priority'] as const;
const OPTION_KEYS = ['headers', 'params', 'json', 'body', 'timeout', 'redirect', 'signal', ...FETCH_OPTIONS] as const;

const HEADERS_SHAPE = 'request: headers must be a plain object, a Headers, or an iterable of [name, value] entries';

function headerPair(entry: unknown): readonly [string, unknown] {
  if (typeof entry !== 'object' || entry === null || !(Symbol.iterator in entry)) throw new TestError('INVALID_ARGUMENT', HEADERS_SHAPE);
  const items: unknown[] = [];
  for (const item of entry as Iterable<unknown>) {
    if (items.length === 2) throw new TestError('INVALID_ARGUMENT', HEADERS_SHAPE);
    items.push(item);
  }
  if (items.length !== 2 || typeof items[0] !== 'string') throw new TestError('INVALID_ARGUMENT', HEADERS_SHAPE);
  return [items[0], items[1]];
}

function* headerEntries(given: unknown): Generator<readonly [string, unknown]> {
  if (given === undefined) return;
  if (isSecret(given)) throw new ConfigurationError('POLICY_DENIED', 'request: headers must not be a Secret');
  if (typeof given !== 'object' || given === null) throw new TestError('INVALID_ARGUMENT', HEADERS_SHAPE);
  try {
    if (Symbol.iterator in given) {
      for (const entry of given as Iterable<unknown>) yield headerPair(entry);
      return;
    }
    if (isPlainObject(given)) {
      for (const key of Object.keys(given)) yield [key, given[key]];
      return;
    }
  } catch {
  }
  throw new TestError('INVALID_ARGUMENT', HEADERS_SHAPE);
}

function appendHeader(headers: Headers, name: string, value: unknown): void {
  if (isSecret(value)) throw new TestError('INVALID_ARGUMENT', `request: header "${name}" must not be a Secret`);
  try {
    validateHeaderName(name);
    if (typeof value === 'symbol') throw new TypeError();
    const text = String(value);
    validateHeaderValue(name, text);
    headers.append(name, text);
  } catch {
    throw new TestError('INVALID_ARGUMENT', `request: header "${name}" has an invalid name or value`);
  }
}

function requestInit(api: string, method: string, url: URL, options: APIRequestOptions | undefined, raw: unknown): RequestInit {
  rejectUnknownOptions(api, options, api === 'request.fetch' ? [...OPTION_KEYS, 'method'] : OPTION_KEYS);
  const headers = new Headers();
  let acceptEncodingName: string | undefined;
  let connectionName: string | undefined;
  for (const [name, value] of headerEntries(options?.headers)) {
    const lower = name.toLowerCase();
    if (OVERWRITTEN_HEADERS.has(lower)) {
      throw new TestError('INVALID_ARGUMENT', `request: header "${name}" is set by fetch itself; leave it out`);
    }
    if (UNSENDABLE_HEADERS.has(lower)) {
      throw new TestError('INVALID_ARGUMENT', `request: header "${name}" cannot be sent with fetch; leave it out`);
    }
    if (lower === 'connection') connectionName = name;
    if (lower === 'accept-encoding') acceptEncodingName = name;
    appendHeader(headers, name, value);
  }
  if (connectionName !== undefined && !CONNECTION_VALUES.has((headers.get('connection') ?? '').trim().toLowerCase())) {
    throw new TestError('INVALID_ARGUMENT', `request: header "${connectionName}" must be close or keep-alive; fetch manages the connection`);
  }
  if (acceptEncodingName !== undefined && headers.has('range')) {
    throw new TestError(
      'INVALID_ARGUMENT',
      `request: header "${acceptEncodingName}" cannot be combined with "range"; fetch appends identity to accept-encoding on range requests`,
    );
  }
  const body = requestBody(options?.json, raw, headers);
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new TestError('INVALID_ARGUMENT', `request: a ${method} request takes no body`);
  }
  const redirect = requestRedirect(options?.redirect);
  const init: RequestInit & { duplex?: 'half' } = { method, headers, ...fetchOptions(url, method, options) };
  if (redirect !== undefined) init.redirect = redirect;
  if (body instanceof GuardedUpload) {
    if (init.duplex !== 'half') throw new TestError('INVALID_ARGUMENT', 'request: a streamed body requires duplex: "half"');
    if (init.keepalive) throw new TestError('INVALID_ARGUMENT', 'request: keepalive cannot be used with a streamed body');
  }
  if (body !== undefined) init.body = body as BodyInit;
  return init;
}

function fetchOptions(url: URL, method: string, options: APIRequestOptions | undefined): RequestInit & { duplex?: 'half' } {
  const init: RequestInit & { duplex?: 'half' } = {};
  for (const key of FETCH_OPTIONS) {
    const value = options?.[key];
    if (value === undefined) continue;
    if (key === 'duplex' && value !== 'half') throw new TestError('INVALID_ARGUMENT', 'request: duplex must be "half"');
    if (key === 'priority' && value !== 'auto' && value !== 'high' && value !== 'low') {
      throw new TestError('INVALID_ARGUMENT', 'request: priority must be "auto", "high", or "low"');
    }
    if (key === 'integrity') init.integrity = integrityMetadata(value);
    else Object.assign(init, { [key]: value });
  }
  if (Object.keys(init).length === 0 && NORMALIZED_METHODS.has(method)) return init;
  let checked: Request;
  try {
    checked = new Request(url, { ...init, method });
  } catch {
    throw new TestError('INVALID_ARGUMENT', 'request: invalid Fetch options');
  }
  if (checked.method !== method) throw new TestError('INVALID_ARGUMENT', 'request: this runtime cannot send the method as written');
  if (init.integrity && !checked.integrity) throw new TestError('INVALID_ARGUMENT', 'request: this runtime does not support integrity checks');
  const droppedReferrer = init.referrer && init.referrer !== 'about:client' && !checked.referrer;
  if (droppedReferrer || (init.referrerPolicy && !checked.referrerPolicy)) {
    throw new TestError('INVALID_ARGUMENT', 'request: this runtime does not support the referrer settings');
  }
  if (checked.cache === 'only-if-cached') throw new TestError('INVALID_ARGUMENT', 'request: only-if-cached requires same-origin mode');
  return init;
}

function integrityMetadata(value: unknown): string {
  if (value === '') return '';
  const hashes: string[] = [];
  if (typeof value === 'string') {
    for (const token of value.split(/[\t\n\f\r ]+/)) {
      const match = /^sha(256|384|512)-([a-z0-9+/_-]+={0,2})(?:\?[!-~]*)?$/i.exec(token);
      if (!match) continue;
      const digest = match[2]!.replaceAll('-', '+').replaceAll('_', '/');
      const bytes = Buffer.from(digest, 'base64');
      if (bytes.length * 8 !== Number(match[1])) continue;
      const canonical = bytes.toString('base64');
      if (digest === canonical || digest === canonical.replace(/=+$/, '')) hashes.push(`sha${match[1]}-${canonical}`);
    }
  }
  if (hashes.length === 0) throw new TestError('INVALID_ARGUMENT', 'request: integrity requires a base64 sha256, sha384, or sha512 digest');
  return hashes.join(' ');
}

function requestRedirect(redirect: unknown): RequestRedirect | undefined {
  if (redirect === undefined) return undefined;
  if (typeof redirect !== 'string' || !REDIRECT_MODES.has(redirect as RequestRedirect)) {
    throw new TestError('INVALID_ARGUMENT', 'request: redirect must be "follow", "manual", or "error"');
  }
  return redirect as RequestRedirect;
}

type UploadStream = ReadableStream<Uint8Array | string> | AsyncIterable<Uint8Array | string>;
type SentBody = string | FormData | Blob | Uint8Array<ArrayBuffer> | GuardedUpload;
const INVALID_UPLOAD_CHUNK = 'upload chunks must be strings or Uint8Arrays';
const claimedReadables = new WeakSet<Readable>();

class GuardedUpload {
  readonly #source: UploadStream;
  readonly #ownedReadable: Readable | undefined;
  #reader: ReadableStreamDefaultReader<Uint8Array | string> | undefined;
  #iterator: AsyncIterator<Uint8Array | string> | undefined;
  #signal: AbortSignal | undefined;
  #done = false;
  failure?: Error;
  invalidChunk = false;

  constructor(body: UploadStream) {
    this.#source = body;
    if (body instanceof Readable && !Readable.isDisturbed(body) && !claimedReadables.has(body)) {
      claimedReadables.add(body);
      this.#ownedReadable = body;
      body.once('error', () => undefined);
    }
  }

  claim(): void {
    const body = this.#source;
    if (body instanceof ReadableStream) {
      if (body.locked || Readable.isDisturbed(body)) throw new TestError('INVALID_ARGUMENT', 'request: a body stream must be unlocked and unread');
      this.#reader = body.getReader();
    } else {
      if (body instanceof Readable && !this.#ownedReadable) throw new TestError('INVALID_ARGUMENT', 'request: a body stream must be unlocked and unread');
      let open;
      try {
        open = body[Symbol.asyncIterator];
        if (typeof open !== 'function') throw new TypeError();
      } catch {
        throw new TestError('INVALID_ARGUMENT', 'request: cannot read the body iterator');
      }
      try {
        this.#iterator = open.call(body);
      } catch (cause) {
        this.#iterator = { next: () => Promise.reject(cause) };
      }
    }
  }

  watch(signal: AbortSignal): void {
    this.#signal = signal;
    signal.addEventListener('abort', this.cancel, { once: true });
  }

  readonly cancel = (): void => this.#finish(false);

  #finish(completed: boolean): void {
    if (this.#done) return;
    this.#done = true;
    this.#signal?.removeEventListener('abort', this.cancel);
    try {
      if (completed) return;
      this.#ownedReadable?.destroy();
      if (this.#reader) {
        void this.#reader.cancel().catch(() => undefined);
      } else if (this.#source instanceof ReadableStream && !this.#source.locked && !Readable.isDisturbed(this.#source)) {
        void this.#source.cancel().catch(() => undefined);
      }
      void this.#iterator?.return?.().catch(() => undefined);
    } catch {
    } finally {
      if (this.#ownedReadable) claimedReadables.delete(this.#ownedReadable);
      this.#reader?.releaseLock();
    }
  }

  async *[Symbol.asyncIterator]() {
    if (this.#done) return;
    try {
      while (!this.#done) {
        const result = this.#reader ? await this.#reader.read() : await this.#iterator!.next();
        if (this.#done) return;
        if (result.done) return this.#finish(true);
        const chunk: unknown = result.value;
        if (typeof chunk !== 'string' && !isUint8Array(chunk)) {
          this.invalidChunk = true;
          throw new TypeError(INVALID_UPLOAD_CHUNK);
        }
        yield chunk;
      }
    } catch (cause) {
      if (this.#done) return;
      this.failure = withCallerCause(new Error('upload stream failed'), cause);
      throw this.failure;
    } finally {
      this.cancel();
    }
  }
}

function isUploadStream(body: unknown): body is UploadStream {
  return body instanceof ReadableStream ||
    (typeof body === 'object' && body !== null && Symbol.asyncIterator in body);
}

function requestBody(json: unknown, raw: unknown, headers: Headers): SentBody | undefined {
  if (json !== undefined && raw !== undefined) throw new TestError('INVALID_ARGUMENT', 'request: pass json or body, not both');
  if (raw !== undefined) return rawBody(raw, headers);
  if (json === undefined) return undefined;
  validateJsonValue(json, 'request: json');
  const text = JSON.stringify(json);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  return text;
}

function rawBody(raw: unknown, headers: Headers): SentBody {
  if (typeof raw === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
    return raw;
  }
  if (isSecret(raw)) throw new ConfigurationError('POLICY_DENIED', 'request: body must not be a Secret');
  if (raw instanceof URLSearchParams) {
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    return raw.toString();
  }
  if (raw instanceof FormData) {
    if (headers.has('content-type')) {
      throw new TestError('INVALID_ARGUMENT', 'request: header "content-type" cannot be set with a FormData body; fetch writes it with the multipart boundary');
    }
    const form = new FormData();
    for (const [name, value] of raw) form.append(name, value);
    return form;
  }
  if (raw instanceof Blob) return raw;
  try {
    if (isArrayBuffer(raw)) return new Uint8Array(raw.slice(0));
    if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice();
  } catch {
    throw new TestError('INVALID_ARGUMENT', 'request: body bytes cannot be read; their buffer was detached');
  }
  if (raw instanceof GuardedUpload) return raw;
  throw new TestError('INVALID_ARGUMENT', 'request: body must be a string, URLSearchParams, FormData, Blob, ArrayBuffer, typed array, DataView, ReadableStream, or async iterable');
}

function safeResponse(response: Response, label: string): Response {
  const fragment = response.url.indexOf('#');
  if (fragment !== -1) Object.defineProperty(response, 'url', { configurable: true, value: response.url.slice(0, fragment) });
  const clone = response.clone.bind(response);
  Object.defineProperties(response, {
    clone: { configurable: true, writable: true, value: () => safeResponse(clone(), label) },
    json: {
      configurable: true, writable: true,
      value: async () => {
        const text = await response.text();
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new SyntaxError(`the response body of ${label} is not valid JSON`);
        }
      },
    },
  });
  return response;
}
