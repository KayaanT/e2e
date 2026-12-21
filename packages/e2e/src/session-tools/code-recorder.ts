import { AsyncLocalStorage } from 'node:async_hooks';
import type { ReadableStreamIteratorOptions } from 'node:stream/web';
import { classifyError, type E2EError } from '@e2e-dev/core/lib/internal/errors';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';
import { isPromiseLike } from '../internal/promise-like.ts';
import { isLogStream } from '@e2e-dev/core/lib/run/log-stream';

export type Outcome = { readonly source: string; readonly read: boolean; readonly kept?: true; readonly value: unknown } | { readonly source: string; readonly error: E2EError };

export type Drafted = string | { readonly reason: string };

interface Gap {
  readonly gap: string;
}

interface StreamReader {
  readonly stream: ReadableStream;
  readonly text: string;
  readonly how: string;
  readonly preventCancel: boolean;
  name?: string;
}

type Turn = 'running' | 'settled' | 'cut';

const CUT_GRACE_MS = 2_000;
const ALONGSIDE = ' // ran while the line above was still running; a test needs them in one Promise.all';
const CALLBACK = ' // the function brings none of the variables run_code declared: declare the ones it uses';
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const BODY_READS: ReadonlySet<string> = new Set(['json', 'text', 'arrayBuffer', 'bytes']);
type BodyRead = 'keep' | 'name' | undefined;
type Cancellation = 'cancel' | 'return';
const MAX_DEPTH = 50;

class Line<T> extends Promise<T> {
  seen = false;

  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  // oxlint-disable-next-line unicorn/no-thenable -- a Promise's own `then`, overridden to see who waits
  override then<A = T, B = never>(onValue?: ((value: T) => A | PromiseLike<A>) | null, onError?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    this.seen = true;
    return super.then(onValue, onError);
  }
}

const PARKED: unknown = new Proxy(() => undefined, {
  get: (_, key) => {
    if (key === 'then') return () => undefined;
    return typeof key === 'symbol' ? undefined : PARKED;
  },
  apply: () => PARKED,
});

interface Sent {
  readonly line: Line<unknown>;
  settled: Promise<unknown>;
  failed: { readonly cause: unknown } | undefined;
}

interface Split {
  pending: number;
  readonly failedReads: string[];
  readonly calls: { slot: number; called: string; note: string }[];
  lastRead: number;
}

export class KeptFailure {
  constructor(readonly cause: unknown) {}
}

const insideFunction = new AsyncLocalStorage<true>();

export class Recorder {
  private readonly slots = new Map<number, Outcome | Gap | undefined>();
  private nextSlot = 0;
  private readonly reals = new WeakMap<object, object>();
  private readonly proxies = new WeakMap<object, object>();
  private readonly sources = new WeakMap<object, string>();
  private readonly handlers = new WeakMap<object, object>();
  private readonly functions: object[] = [];
  private readonly sentAsText = new WeakSet<object>();
  private readonly sent = new Set<Sent>();
  private readonly pending = new Set<Sent>();
  private cancelling = 0;
  private readonly splits = new WeakMap<object, Split>();
  private readonly bodies = new WeakMap<object, string>();
  private readonly checked = new WeakSet<object>();
  private readonly readers = new WeakMap<object, StreamReader>();
  private readonly chunked = new WeakSet<object>();
  private readonly summaries = new WeakMap<object, { chunks: number; bytes: number }>();
  private readonly subscriptions: (() => void)[] = [];
  private unsubscribed = false;
  private turn: Turn = 'running';

  constructor(
    private readonly redact: (text: string) => string,
    private readonly nextHandle: () => number,
    private readonly named: (text: string) => string | undefined = () => undefined,
  ) {}

  private readonly reading = new Set<string>();

  private reserve(entry?: Outcome | Gap): number {
    const slot = this.nextSlot++;
    this.slots.set(slot, entry);
    return slot;
  }

  get outcomes(): readonly Outcome[] {
    return [...this.slots.values()].filter((slot): slot is Outcome => slot !== undefined && !('gap' in slot));
  }

  get drafted(): readonly Drafted[] {
    return [...this.slots.values()].flatMap((slot): Drafted[] => {
      if (slot === undefined || 'error' in slot) return [];
      if ('gap' in slot) return [{ reason: slot.gap }];
      return slot.read && slot.kept !== true ? [] : [slot.source];
    });
  }

  wrap<T extends object>(real: T, text: string, reads = false): T {
    if (reads) this.reading.add(text);
    const known = this.proxies.get(real);
    if (known !== undefined) return known as T;
    const proxy = new Proxy(typeof real === 'function' ? () => undefined : {}, {
      get: (_, key) => (typeof key === 'symbol' ? this.symbol(real, key, text) : this.member(real, key, memberText(text, key))),
      apply: (_, __, args: unknown[]) => this.call(real, undefined, text, args),
      set: (_, key, value) => Reflect.set(real, key, value, real),
      has: (_, key) => Reflect.has(real, key),
      ownKeys: () => Reflect.ownKeys(real),
      getOwnPropertyDescriptor: (_, key) => {
        const descriptor = Reflect.getOwnPropertyDescriptor(real, key);
        return descriptor === undefined ? undefined : { ...descriptor, configurable: true };
      },
      getPrototypeOf: () => Reflect.getPrototypeOf(real),
    });
    this.reals.set(proxy, real);
    this.proxies.set(real, proxy);
    this.sources.set(proxy, text);
    return proxy as T;
  }

  textOf(value: unknown): string | undefined {
    return (typeof value === 'object' || typeof value === 'function') && value !== null && this.reals.has(value) ? this.sources.get(value) : undefined;
  }

  async end(cut: AbortSignal): Promise<{ readonly unawaited: number; readonly lost: { readonly cause: unknown } | undefined }> {
    this.turn = cut.aborted ? 'cut' : 'settled';
    const unawaited = [...this.pending].filter((sent) => !sent.line.seen).length;
    const settled = (async (): Promise<void> => {
      while (this.pending.size > 0) await Promise.all([...this.pending].map((sent) => sent.settled));
    })();
    const aborted = new Promise<void>((resolve) => {
      if (cut.aborted) resolve();
      else cut.addEventListener('abort', () => resolve(), { once: true });
    });
    await Promise.race([settled, aborted]);
    if (this.pending.size > 0) {
      this.turn = 'cut';
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([settled, new Promise((resolve) => void (timer = setTimeout(resolve, CUT_GRACE_MS)))]);
      clearTimeout(timer);
    }
    this.unsubscribed = true;
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    const lost = [...this.sent].find((sent) => sent.failed !== undefined && !sent.line.seen);
    return { unawaited, lost: lost?.failed };
  }

  private symbol(real: object, key: symbol, text: string): unknown {
    const value = own(real, key);
    const looped = real instanceof ReadableStream ? { stream: real, text } : this.readers.get(real);
    if (key !== Symbol.asyncIterator || looped === undefined || typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      this.unwritten(looped.stream, looped.text, 'for await');
      return Reflect.apply(value as (...values: unknown[]) => unknown, undefined, args);
    };
  }

  private unwritten(stream: object, text: string, how: string): void {
    if (this.turn !== 'running' || insideFunction.getStore() !== undefined) return;
    this.consuming(stream);
    if (this.chunked.has(stream)) return;
    this.chunked.add(stream);
    this.reserve({ gap: `the code read ${text} in chunks with ${how}; restore that loop in the test, which otherwise passes on a transfer that stops early` });
  }

  private member(real: object, key: string, text: string): unknown {
    const value: unknown = Reflect.get(real, key, real);
    if (typeof value === 'function') return (...args: unknown[]) => this.call(value, real, text, args);
    if (key === 'body' && real instanceof Response && value instanceof ReadableStream) this.bodies.set(value, text);
    return this.given(value, text);
  }

  private given(value: unknown, text: string, depth = 0): unknown {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || isPromiseLike(value)) return value;
    if (Array.isArray(value) && !isData(value, 0) && depth < MAX_DEPTH) {
      const items = value.map((item, index) => this.given(item, `${text}[${String(index)}]`, depth + 1));
      this.sources.set(items, text);
      return items;
    }
    if (!isData(value, 0)) return this.wrap(value, text);
    this.sources.set(value, text);
    if (depth < MAX_DEPTH && isPlainObject(value)) for (const [key, item] of Object.entries(value)) this.given(item, memberText(text, key), depth + 1);
    return value;
  }

  private checkBody(stream: object): void {
    if (this.checked.has(stream)) return;
    const body = this.bodies.get(stream);
    if (body === undefined) return;
    this.checked.add(stream);
    this.reserve({ source: `if (${body} === null) throw new Error('the response has no body');`, read: false, value: undefined });
  }

  private call(method: object, receiver: object | undefined, text: string, args: unknown[]): unknown {
    if (this.turn === 'cut') return PARKED;
    const requestOptions = (index: number): boolean => index === 1 && text.startsWith('request.');
    const spelled = (line: boolean, target = text): string => `${target}(${args.map((arg, index) => this.spell(arg, 0, line, requestOptions(index) ? 'request' : undefined)).join(', ')})`;
    const called = spelled(false);
    const recording = this.turn === 'running' && insideFunction.getStore() === undefined;
    const alongside = this.pending.size > this.cancelling;
    const logRead = receiver !== undefined && isLogStream(receiver);
    const options = args[1];
    const body: unknown = requestOptions(1) && isPlainObject(options) ? Object.getOwnPropertyDescriptor(options, 'body')?.value : undefined;
    const upload = body instanceof ReadableStream ? this.reals.get(body) : undefined;
    if (recording) {
      if (receiver instanceof ReadableStream) this.checkBody(receiver);
      if (upload !== undefined) this.checkBody(upload);
    }
    const reader = receiver === undefined ? undefined : this.readers.get(receiver);
    const chunk = reader !== undefined && (text.endsWith('.read') || text.endsWith('.next')) && this.reading.has(rootOf(text));
    if (chunk) this.unwritten(reader.stream, reader.text, reader.how);
    const unread = receiver instanceof Response && !receiver.bodyUsed;
    let returned: unknown;
    try {
      returned = Reflect.apply(method as (...values: unknown[]) => unknown, receiver, args.map((arg, index) => this.real(arg, 0, requestOptions(index))));
    } catch (cause) {
      if (recording) this.reserve({ source: `${called};`, error: classifyError(cause) });
      throw cause;
    }
    if (receiver instanceof ReadableStream && typeof returned === 'object' && returned !== null) {
      const taken = ['getReader', 'values'].find((name) => text.endsWith(`.${name}`));
      if (taken !== undefined) {
        const preventCancel = taken === 'values' && Boolean((args[0] as ReadableStreamIteratorOptions | undefined)?.preventCancel);
        this.readers.set(returned, { stream: receiver, text: text.slice(0, -taken.length - 1), how: `${taken}()`, preventCancel });
      }
    }
    if (logRead && typeof returned === 'function') {
      const unsubscribe = (): unknown => Reflect.apply(returned, undefined, []);
      if (this.unsubscribed) {
        unsubscribe();
      } else {
        this.subscriptions.push(unsubscribe);
      }
    }

    if (receiver !== undefined && reader !== undefined && text.endsWith('.releaseLock')) {
      this.readers.delete(receiver);
      if (recording && reader.name !== undefined) this.reserve({ source: `${reader.name}.releaseLock();`, read: false, value: undefined });
    }

    const branches = recording ? splitBody(receiver, returned, text) : undefined;
    if (branches !== undefined && receiver !== undefined) {
      const split = this.splits.get(receiver) ?? { pending: 0, calls: [], failedReads: [], lastRead: -1 };
      for (const branch of branches) if (branch !== null) this.splits.set(branch, split);
      return this.resolved(returned, this.reserve(), `${called};`, '', text, args, logRead, undefined);
    }
    if (!isPromiseLike(returned)) return this.given(returned, called);
    if (!recording) return Promise.resolve(returned).then((value) => this.given(value, called));
    if (chunk) return this.chunk(reader.stream, returned, `await ${called};`);

    let bodyRead: BodyRead;
    if (receiver instanceof Response) {
      const pending = this.consuming(receiver);
      if (BODY_READS.has(text.slice(text.lastIndexOf('.') + 1))) bodyRead = pending ? 'name' : 'keep';
    }
    const cancellation = cancellationOf(reader, text);
    const stream = receiver instanceof ReadableStream && !receiver.locked ? receiver : reader?.stream;
    const consumed = unread && receiver.bodyUsed ? receiver : undefined;
    if (upload !== undefined) this.consuming(upload);
    const branch = cancellation === undefined ? consumed ?? upload : stream;
    const split = branch === undefined ? undefined : this.splits.get(branch);
    const target = cancellation !== undefined && reader !== undefined ? this.readerCancel(reader, text, cancellation) : text;
    return this.line(spelled(true, target), returned, text, args, alongside ? ALONGSIDE : '', logRead, bodyRead, split, cancellation, this.textOf(body));
  }

  private consuming(branch: object): boolean {
    const split = this.splits.get(branch);
    if (split === undefined || split.calls.length === 0) return false;
    split.lastRead = this.nextSlot;
    return true;
  }

  private readerCancel(reader: StreamReader, text: string, cancellation: Cancellation): string {
    if (reader.name === undefined) {
      reader.name = `reader${String(this.nextHandle())}`;
      this.reserve({ source: `const ${reader.name} = ${text.slice(0, text.lastIndexOf('.'))};`, read: false, value: undefined });
    }
    return `${reader.name}.${cancellation === 'return' ? 'return?.' : 'cancel'}`;
  }

  private chunk(stream: object, returned: PromiseLike<unknown>, source: string): Promise<unknown> {
    const slot = this.reserve();
    const line = new Line<unknown>((resolve, reject) => {
      returned.then((result) => {
        const summary = this.summaries.get(stream);
        const totals = summary ?? { chunks: 0, bytes: 0 };
        const { done, value } = result as ReadableStreamReadResult<Uint8Array>;
        if (!done) {
          totals.chunks++;
          if (ArrayBuffer.isView(value)) totals.bytes += value.byteLength;
        }
        if (summary === undefined) {
          this.summaries.set(stream, totals);
          this.slots.set(slot, { source, read: true, value: totals });
        } else {
          this.slots.delete(slot);
        }
        resolve(result);
      }, reject);
    });
    return this.track(line, (cause) => this.slots.set(slot, { source, error: classifyError(cause) }));
  }

  private line(called: string, returned: PromiseLike<unknown>, text: string, args: readonly unknown[], note: string, logRead: boolean, bodyRead: BodyRead, split: Split | undefined, cancellation: Cancellation | undefined, upload: string | undefined): Promise<unknown> {
    const slot = this.reserve();
    const source = `await ${called};`;
    if (split !== undefined) {
      split.pending++;
      if (cancellation !== undefined) {
        split.calls.push({ slot, called, note });
        this.cancelling++;
      }
    }
    const line = new Line<unknown>((resolve, reject) => {
      returned.then((value) => {
        if (value instanceof KeptFailure) {
          this.slots.set(slot, { source, error: classifyError(value.cause) });
          resolve(undefined);
        } else if (cancellation === 'return') {
          this.slots.set(slot, { source: source + note, read: false, value: undefined });
          resolve(value);
        } else {
          resolve(this.resolved(value, slot, source, note, text, args, logRead, bodyRead));
        }
      }, reject);
    });
    return this.track(line, (cause) => {
      this.slots.set(slot, { source, error: classifyError(cause) });
      if (split !== undefined && cancellation === undefined) {
        const branch = upload ?? `${text.slice(0, text.lastIndexOf('.'))}.body`;
        split.failedReads.push(`${branch}?.cancel()`);
      }
    }, split, cancellation !== undefined);
  }

  private finishCancel(split: Split): void {
    if (--split.pending > 0 || split.calls.length === 0) return;
    const calls = split.calls.splice(0).filter(({ slot }) => {
      const outcome = this.slots.get(slot);
      return outcome !== undefined && 'read' in outcome;
    });
    const last = calls.at(-1);
    if (last === undefined) return;
    const awaitSlot = split.lastRead > last.slot ? this.reserve() : last.slot;
    let start = calls.length;
    if (awaitSlot === last.slot) {
      start--;
      while (start > 0 && calls[start - 1]!.slot + 1 === calls[start]!.slot) start--;
    }
    const promises = calls.map(({ slot, called, note }, index) => {
      if (index >= start) {
        if (slot !== awaitSlot) this.slots.delete(slot);
        return called;
      }
      const name = `cancel${String(this.nextHandle())}`;
      this.slots.set(slot, { source: `const ${name} = ${called};${note}`, read: false, value: undefined });
      return name;
    });
    promises.push(...split.failedReads.splice(0));
    const expression = promises.length === 1 ? promises[0]! : `Promise.all([${promises.join(', ')}])`;
    this.slots.set(awaitSlot, { source: `await ${expression};${calls[start]?.note ?? ''}`, read: false, value: undefined });
  }

  private track(line: Line<unknown>, failed: (cause: unknown) => void, split?: Split, cancelling = false): Promise<unknown> {
    const sent: Sent = { line, failed: undefined, settled: Promise.resolve() };
    const settled = (): void => {
      this.pending.delete(sent);
      if (split !== undefined) {
        if (cancelling) this.cancelling--;
        this.finishCancel(split);
      }
    };
    sent.settled = Promise.prototype.then.call(
      line,
      () => {
        this.sent.delete(sent);
        settled();
      },
      (cause: unknown) => {
        sent.failed = { cause };
        failed(cause);
        settled();
      },
    );
    this.sent.add(sent);
    this.pending.add(sent);
    return sent.line;
  }

  private resolved(value: unknown, slot: number, source: string, alongside: string, text: string, args: readonly unknown[], logRead: boolean, bodyRead: BodyRead): unknown {
    let note = alongside;
    if (this.functions.some((code) => !this.sentAsText.has(code) && source.includes(Function.prototype.toString.call(code)))) note = `${CALLBACK}${note}`;
    if (isData(value, 0)) {
      const read =
        value !== undefined &&
        (this.reading.has(rootOf(text)) || logRead) &&
        !ANSWERING_ACTIONS.has(text.slice(text.lastIndexOf('.') + 1)) &&
        !args.some((arg) => holdsFunction(arg, 0));
      if (bodyRead === 'name') {
        const name = `${text.slice(text.lastIndexOf('.') + 1)}${String(this.nextHandle())}`;
        if (typeof value === 'object' && value !== null) this.sources.set(value, name);
        source = `const ${name} = ${source}`;
      }
      this.slots.set(slot, { source: read && !bodyRead ? source : `${source}${note}`, read, ...(read && bodyRead ? { kept: true as const } : {}), value });
      return value;
    }
    const member = text.slice(text.lastIndexOf('.') + 1);
    const name = `${IDENTIFIER.test(member) ? member : 'object'}${String(this.nextHandle())}`;
    if (this.reading.has(rootOf(text))) this.reading.add(name);
    this.slots.set(slot, { source: `const ${name} = ${source}${note}`, read: false, value: undefined });
    return this.given(value, name);
  }

  private real(value: unknown, depth: number, requestOptions = false): unknown {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || depth > MAX_DEPTH) return value;
    const real = this.reals.get(value);
    if (real !== undefined) return real;
    if (typeof value === 'function') return isCallback(value) ? this.handler(value) : value;
    if (Array.isArray(value)) {
      const items = value.map((item) => this.real(item, depth + 1));
      return items.every((item, index) => item === value[index]) ? value : items;
    }
    if (!isPlainObject(value)) return value;
    if (requestOptions && (hasGetter(value, 'headers') || hasGetter(value, 'body'))) return value;
    const entries = Object.entries(value).map(([key, item]) => {
      const keep = requestOptions && (key === 'headers' || (key === 'body' && streamedBody(item) && this.textOf(item) === undefined));
      return [key, keep ? item : this.real(item, depth + 1)] as const;
    });
    return entries.every(([key, item]) => item === Reflect.get(value, key)) ? value : Object.fromEntries(entries);
  }

  private handler(code: object): object {
    const known = this.handlers.get(code);
    if (known !== undefined) return known;
    const inCall = AsyncLocalStorage.snapshot();
    const handler = function (this: unknown, ...args: unknown[]): unknown {
      return inCall(() => insideFunction.run(true, () => Reflect.apply(code as (...values: unknown[]) => unknown, this, args)));
    };
    const name: unknown = Reflect.get(code, 'name');
    const length: unknown = Reflect.get(code, 'length');
    Object.defineProperties(handler, {
      toString: {
        value: () => {
          this.sentAsText.add(code);
          return Function.prototype.toString.call(code);
        },
      },
      name: { value: name },
      length: { value: length },
    });
    this.handlers.set(code, handler);
    return handler;
  }

  private spell(value: unknown, depth: number, byName = false, kind?: 'request' | 'headers'): string {
    if (typeof value === 'string' && byName) {
      const named = this.named(value);
      if (named !== undefined) return named;
    }
    if (typeof value === 'string') return `'${this.redact(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r')}'`;
    if (typeof value === 'bigint') return `${String(value)}n`;
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'symbol') return String(value);
    const known = this.sources.get(value);
    if (known !== undefined) return known;
    if (typeof value === 'function' && !isCallback(value)) return String(Reflect.get(value, 'name') as unknown);
    if (typeof value === 'function') {
      this.functions.push(value);
      return Function.prototype.toString.call(value);
    }
    if (value instanceof RegExp) return String(value);
    if (depth > MAX_DEPTH) return 'undefined';
    if (Array.isArray(value)) return `[${value.map((item) => this.spell(item, depth + 1, byName)).join(', ')}]`;
    if (value instanceof Date) return `new Date(${String(value.getTime())})`;
    if (value instanceof URLSearchParams || value instanceof Headers) {
      const entries = [...value].map(([name, item]) => `[${this.spell(name, depth + 2)}, ${this.spell(item, depth + 2, byName)}]`);
      return `new ${value instanceof Headers ? 'Headers' : 'URLSearchParams'}([${entries.join(', ')}])`;
    }
    if (!isPlainObject(value)) return `(() => { throw new Error('run_code passed ${describeClass(value)} here: build it in the test'); })()`;
    if (kind === 'request' && hasGetter(value, 'headers')) return REBUILD_HEADERS;
    if (kind === 'request' && hasGetter(value, 'body')) return REBUILD_BODY;
    const entries = Object.entries(value).filter(([, item]) => kind === 'headers' || item !== undefined);
    const keyOf = (key: string): string => {
      if (key === '__proto__') return "['__proto__']";
      return IDENTIFIER.test(key) ? key : JSON.stringify(key);
    };
    const fields = entries.map(([key, item]) => {
      if (kind === 'request' && key === 'headers') return `headers: ${this.spellHeaders(item, depth + 1, byName)}`;
      if (kind === 'request' && key === 'body' && streamedBody(item)) {
        const source = this.textOf(item);
        return `body: ${source ?? REBUILD_BODY}`;
      }
      return `${keyOf(key)}: ${this.spell(item, depth + 1, byName)}`;
    });
    return `{ ${fields.join(', ')} }`;
  }

  private spellHeaders(value: unknown, depth: number, byName: boolean): string {
    if (Array.isArray(value)) {
      if (!dataArray(value)) return REBUILD_HEADERS;
      const pairs: string[] = [];
      for (const entry of value) {
        if (!dataArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || opaqueHeader(entry[1])) return REBUILD_HEADERS;
        pairs.push(`[${this.spell(entry[0], depth + 2)}, ${this.spell(entry[1], depth + 2, byName)}]`);
      }
      return `[${pairs.join(', ')}]`;
    }
    if (customHeaders(value)) return REBUILD_HEADERS;
    return this.spell(value, depth, byName, 'headers');
  }
}

function cancellationOf(reader: StreamReader | undefined, text: string): Cancellation | undefined {
  if (reader !== undefined && !reader.preventCancel && text.endsWith('.return')) return 'return';
  return text.endsWith('.cancel') ? 'cancel' : undefined;
}

function splitBody(receiver: object | undefined, returned: unknown, text: string): readonly (object | null)[] | undefined {
  if (text.endsWith('.clone') && receiver instanceof Response && returned instanceof Response) return [receiver, returned, receiver.body, returned.body];
  if (text.endsWith('.tee') && receiver instanceof ReadableStream && Array.isArray(returned)) return returned.filter((stream) => stream instanceof ReadableStream);
  return undefined;
}

const REBUILD_HEADERS = `(() => { throw new Error('run_code passed custom headers here: build them in the test'); })()`;

const REBUILD_BODY = `(() => { throw new Error('run_code passed a custom body here: build it in the test'); })()`;

function hasGetter(options: object, key: string): boolean {
  return Object.getOwnPropertyDescriptor(options, key)?.get !== undefined;
}

function streamedBody(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

function opaqueHeader(value: unknown): boolean {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function dataArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Object.hasOwn(value, Symbol.iterator)) return false;
  for (let i = 0; i < value.length; i++) {
    const slot = Object.getOwnPropertyDescriptor(value, i);
    if (slot === undefined || !('value' in slot)) return false;
  }
  return true;
}

function customHeaders(value: unknown): boolean {
  if (value instanceof Headers || value instanceof URLSearchParams) {
    const prototype = value instanceof Headers ? Headers.prototype : URLSearchParams.prototype;
    return Object.getPrototypeOf(value) !== prototype || Object.hasOwn(value, Symbol.iterator);
  }
  if (!isPlainObject(value)) return false;
  if (Symbol.iterator in value) return true;
  return Object.values(Object.getOwnPropertyDescriptors(value)).some((property) =>
    property.enumerable && (property.get !== undefined || opaqueHeader(property.value)));
}

function own(real: object, key: symbol): unknown {
  const value: unknown = Reflect.get(real, key, real);
  return typeof value === 'function' ? (value.bind(real) as unknown) : value;
}

function describeClass(value: object): string {
  const name: unknown = value.constructor?.name;
  if (typeof name !== 'string' || !IDENTIFIER.test(name)) return 'an object';
  return `${/^[AEIO]/.test(name) ? 'an' : 'a'} ${name}`;
}

const ANSWERING_ACTIONS: ReadonlySet<string> = new Set(['screenshot', 'stopRecording', 'evaluate', 'callTool']);

function rootOf(text: string): string {
  return /^[A-Za-z_$][\w$]*/.exec(text)?.[0] ?? '';
}

function memberText(text: string, key: string): string {
  if (/^\d+$/.test(key)) {
    return `${text}[${key}]`;
  }

  return IDENTIFIER.test(key) ? `${text}.${key}` : `${text}[${JSON.stringify(key)}]`;
}

function isCallback(value: object): boolean {
  const source = Function.prototype.toString.call(value);
  return !source.startsWith('class') && !/\{\s*\[native code\]\s*\}$/.test(source);
}

function isData(value: unknown, depth: number): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return true;
  if (typeof value !== 'object' || depth > MAX_DEPTH) return false;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return true;
  if (value instanceof Map || value instanceof Set) return true;
  if (value instanceof Date || value instanceof RegExp || value instanceof URL) return true;
  if (Array.isArray(value)) return value.every((item) => isData(item, depth + 1));
  if (!isPlainObject(value)) return false;
  return Object.values(value).every((item) => isData(item, depth + 1));
}

function holdsFunction(value: unknown, depth: number): boolean {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.some((item) => holdsFunction(item, depth + 1));
  return isPlainObject(value) && Object.values(value).some((item) => holdsFunction(item, depth + 1));
}
