import { deserialize, serialize } from 'node:v8';
import { errorMessage, InfrastructureError, ConfigurationError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';
import { holdSecretRegistry, type SecretRegistry } from '@e2e-dev/core/lib/secrets';
import type { Service } from '../types/services.ts';

const ABORTED = Symbol('aborted');

type ValuePath = readonly (string | number)[];

type ServiceFunction = (args: readonly unknown[]) => unknown;

export type ServiceWire = {
  readonly data: string;
  readonly functions: readonly ValuePath[];
  readonly hiddenNames?: readonly string[];
};

export type ServiceReply = { readonly result: string } | { readonly error: string; readonly properties: string };

export type ServiceCaller = (call: number, args: string) => Promise<ServiceReply>;

/** A configured service, with the names of the services it needs. */
export type ResolvedService = {
  readonly name: string;
  readonly service: Service<object, boolean>;
  readonly needs: readonly string[];
};

type StartedService = {
  readonly name: string;
  readonly generator: AsyncGenerator<object, void, undefined>;
  readonly controller: AbortController;
  readonly first: Promise<IteratorResult<object, void>>;
  settled: boolean;
  readonly shutdownTimeout: number;
};

type CopyCheck = {
  readonly to: string;
  readonly refuse: (problem: string) => Error;
  readonly onFunction?: (call: ServiceFunction, path: ValuePath) => unknown;
  readonly copies: Map<object, unknown>;
};

export type ServiceHooks = {
  starting(name: string): void;
  ready(name: string, durationMs: number): void;
  stopFailed(cause: unknown): void;
};

export type RunServices = {
  readonly wire: ServiceWire;
  readonly call: ServiceCaller;
  stop(onFailure: (cause: unknown) => void): Promise<void>;
};

export const NO_SERVICES: RunServices = {
  wire: { data: encode({}), functions: [] },
  call: async () => errorReply(new Error("this run doesn't have any services")),
  stop: async () => undefined,
};

export function seenServices(services: readonly ResolvedService[], needs: readonly string[]): readonly ResolvedService[] {
  return services.filter(({ name, service }) => service.autoStart !== false || needs.includes(name));
}

export function servicesToStart(services: readonly ResolvedService[], needs: readonly string[]): readonly ResolvedService[] {
  const starting = new Set(seenServices(services, needs).map(({ name }) => name));

  for (const { name, needs: own } of services.toReversed()) {
    if (starting.has(name)) {
      for (const need of own) {
        starting.add(need);
      }
    }
  }

  return services.filter(({ name }) => starting.has(name));
}

export function pickServices(services: Pick<RunServices, 'wire' | 'call'>, names: readonly string[]): Pick<RunServices, 'wire' | 'call'> {
  if (names.length === 0) {
    return NO_SERVICES;
  }

  const data = decode(services.wire.data);

  if (!isPlainObject(data) || Object.keys(data).every((name) => names.includes(name))) {
    return services;
  }

  const values = Object.create(null) as Record<string, unknown>;

  for (const name of names) {
    if (Object.hasOwn(data, name)) {
      values[name] = data[name];
    }
  }

  const functions = services.wire.functions.flatMap((path, index) => (names.includes(String(path[0])) ? [{ path, call: services.call, index }] : []));

  return {
    wire: { data: encode(values), functions: functions.map(({ path }) => path) },
    call: forwardCalls(functions),
  };
}

export function mergeServices(parts: readonly RunServices[]): RunServices {
  const values = Object.create(null) as Record<string, unknown>;

  for (const part of parts) {
    const data = decode(part.wire.data);

    if (isPlainObject(data)) {
      Object.assign(values, data);
    }
  }

  const functions = parts.flatMap((part) => part.wire.functions.map((path, index) => ({ path, call: part.call, index })));
  const remaining = [...parts];

  return {
    wire: { data: encode(values), functions: functions.map(({ path }) => path) },
    call: forwardCalls(functions),
    stop: async (onFailure) => {
      for (const part of remaining.splice(0).toReversed()) {
        try {
          await part.stop(onFailure);
        } catch (cause) {
          onFailure(cause);
        }
      }
    },
  };
}

function forwardCalls(functions: readonly { readonly call: ServiceCaller; readonly index: number }[]): ServiceCaller {
  return async (call, args) => {
    const entry = functions[call];

    if (entry === undefined) {
      return errorReply(new Error(`no service function has index ${call}`));
    }

    return entry.call(entry.index, args);
  };
}

export async function startServices(
  services: readonly ResolvedService[],
  signal: AbortSignal,
  force: AbortSignal,
  hooks: ServiceHooks,
  registry?: SecretRegistry,
  needed?: Pick<RunServices, 'wire' | 'call'>,
): Promise<RunServices> {
  const hold = (): (() => void) => (registry === undefined ? () => undefined : holdSecretRegistry(registry));
  const started: StartedService[] = [];
  const values = Object.create(null) as Record<string, unknown>;
  const functions: { readonly path: ValuePath; readonly call: ServiceFunction }[] = [];

  const wire = (): ServiceWire => ({ data: encode(values), functions: functions.map(({ path }) => path) });

  const call: ServiceCaller = async (index, args) => {
    const entry = functions[index];

    if (entry === undefined) {
      return errorReply(new Error(`no service function has index ${index}`));
    }

    let result: unknown;

    try {
      const decoded = decode(args);

      result = await entry.call(Array.isArray(decoded) ? decoded : []);
    } catch (cause) {
      return errorReply(cause);
    }

    try {
      const copy = copyValue(result, [], {
        to: 'the caller',
        refuse: (problem) => new Error(`it returned ${problem}`),
        copies: new Map(),
      });

      return { result: encode(copy) };
    } catch (cause) {
      return errorReply(cause);
    }
  };

  const stop = async (onFailure: (cause: unknown) => void): Promise<void> => {
    const stopping = started.splice(0).toReversed();
    const release = hold();

    const abortAll = (): void => {
      for (const service of stopping) {
        service.controller.abort();
      }
    };

    if (force.aborted) {
      abortAll();
    } else {
      force.addEventListener('abort', abortAll, { once: true });
    }

    try {
      for (const service of stopping) {
        try {
          await stopService(service, force);
        } catch (cause) {
          onFailure(cause);
        }
      }
    } finally {
      force.removeEventListener('abort', abortAll);
      release();
    }
  };

  const release = hold();

  try {
    for (const { name, service, needs } of services) {
      if (signal.aborted) {
        break;
      }

      hooks.starting(name);

      if (signal.aborted) {
        break;
      }

      const startedAt = Date.now();
      const available = needs.length === 0 ? NO_SERVICES : pickServices(needed ?? { wire: wire(), call }, needs);
      const received = Object.assign(Object.create(null) as Record<string, unknown>, copyServiceValues(available.wire, available.call));
      const value = await startService(name, service, received, signal, started);

      if (value === ABORTED) {
        break;
      }

      if (!isPlainObject(value)) {
        throw new ConfigurationError('INVALID_SERVICE_VALUE', `service "${name}" yielded ${describe(value)}. Yield a plain object, like { url }`);
      }

      values[name] = copyValue(value, [], {
        to: 'tests',
        refuse: (problem) => new ConfigurationError('INVALID_SERVICE_VALUE', `service "${name}" yielded ${problem}`),
        onFunction: (run, path) => {
          functions.push({ path: [name, ...path], call: run });

          return null;
        },
        copies: new Map(),
      });

      hooks.ready(name, Date.now() - startedAt);
    }

    return {
      wire: wire(),
      call,
      stop,
    };
  } catch (cause) {
    await stop((failure) => hooks.stopFailed(failure));

    throw cause;
  } finally {
    release();
  }
}

async function startService(
  name: string,
  service: Service<object, boolean>,
  needed: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  started: StartedService[],
): Promise<unknown> {
  const limitMs = service.startupTimeout ?? 60_000;

  const controller = new AbortController();

  let generator: AsyncGenerator<object, void, undefined>;

  try {
    generator = service.start({ signal: controller.signal, services: needed });
  } catch (cause) {
    throw startFailure(name, cause);
  }

  const returned: unknown = generator;

  if (typeof returned !== 'object' || returned === null || !(Symbol.asyncIterator in returned)) {
    void Promise.resolve(returned).catch(() => undefined);

    throw new InfrastructureError('SERVICE_START_FAILED', `service "${name}" needs an async generator for start, like async *start() { ... }`);
  }

  const first = Promise.resolve()
    .then(() => generator.next())
    .catch((cause: unknown) => {
      throw startFailure(name, cause);
    });

  const entry: StartedService = { name, generator, controller, first, settled: false, shutdownTimeout: service.shutdownTimeout ?? 10_000 };

  const settle = (): void => {
    entry.settled = true;
  };

  void first.then(settle, settle);

  started.push(entry);

  const timer = setTimeout(() => {
    controller.abort(new InfrastructureError('SERVICE_START_FAILED', `service "${name}" didn't yield within ${limitMs / 1000} seconds`));
  }, limitMs);

  const cancel = (): void => controller.abort(signal.reason);

  signal.addEventListener('abort', cancel, { once: true });

  try {
    const aborted = new Promise<typeof ABORTED>((resolve) => {
      if (controller.signal.aborted) {
        resolve(ABORTED);
      } else {
        controller.signal.addEventListener('abort', () => resolve(ABORTED), { once: true });
      }
    });

    const result = await Promise.race([first, aborted]);

    if (result === ABORTED) {
      if (signal.aborted) {
        return ABORTED;
      }

      throw controller.signal.reason;
    }

    if (result.done === true) {
      throw new InfrastructureError(
        'SERVICE_START_FAILED',
        `service "${name}" finished without yielding. Yield a value once between the startup code and the stop code`,
      );
    }

    return result.value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

async function stopService({ name, generator, controller, first, settled, shutdownTimeout: limitMs }: StartedService, force: AbortSignal): Promise<void> {
  let resumed = false;

  let resolveForced = (): void => undefined;

  const forced = new Promise<false>((resolve) => {
    resolveForced = () => resolve(false);
  });

  const abort = (): void => {
    controller.abort();
    resolveForced();
  };

  if (force.aborted) {
    abort();
  } else {
    force.addEventListener('abort', abort, { once: true });
  }

  let timer: NodeJS.Timeout | undefined;

  const expired = new Promise<typeof ABORTED>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(ABORTED);
    }, limitMs);
  });

  const untilStopped = async <T>(promise: Promise<T>): Promise<T> => {
    const outcome = await Promise.race([promise, expired]).catch((cause: unknown) => {
      throw new InfrastructureError('SERVICE_STOP_FAILED', `service "${name}" failed to stop: ${errorMessage(cause)}`, { cause });
    });

    if (outcome !== ABORTED) {
      return outcome;
    }

    void promise.catch(() => undefined);

    throw new InfrastructureError('SERVICE_STOP_FAILED', `service "${name}" didn't stop within ${limitMs / 1000} seconds`);
  };

  try {
    const outcome = first.then((result) => result.done !== true, () => false);

    const yielded = settled ? await untilStopped(outcome) : await Promise.race([outcome, forced, expired.then(() => false)]);

    if (!yielded) {
      return;
    }

    resumed = true;

    const next = await untilStopped(generator.next());

    if (next.done !== true) {
      await untilStopped(generator.return(undefined));

      throw new InfrastructureError(
        'SERVICE_STOP_FAILED',
        `service "${name}" yielded a second time. Yield only once, and put stop code after the yield`,
      );
    }
  } finally {
    clearTimeout(timer);
    force.removeEventListener('abort', abort);

    if (!resumed) {
      void first
        .then(async (result) => {
          if (result.done !== true && (await generator.next()).done !== true) {
            await generator.return(undefined);
          }
        })
        .catch(() => undefined);
    }
  }
}

function startFailure(name: string, cause: unknown): InfrastructureError {
  return new InfrastructureError('SERVICE_START_FAILED', `service "${name}" failed to start: ${errorMessage(cause)}`, { cause });
}

function copyValue(value: unknown, path: ValuePath, check: CopyCheck, inside?: 'a Map' | 'a Set'): unknown {
  const container = inside === undefined ? '' : ` inside ${inside}`;
  const location = path.length === 0 ? '' : ` at ${pathLabel(path)}`;
  const where = `${container}${location}`;

  if (typeof value === 'function') {
    if (check.onFunction === undefined) {
      throw check.refuse(`a function${where}, which can't be copied to ${check.to}`);
    }

    if (inside !== undefined) {
      throw check.refuse(`a function${where}, but only plain objects and arrays can hold functions for tests`);
    }

    return check.onFunction((args) => Reflect.apply(value, undefined, args), path);
  }

  if (typeof value === 'object' && value !== null) {
    const copied = check.copies.get(value);

    if (copied !== undefined) {
      if (inside !== undefined && reachesFunction(value, new Set())) {
        throw check.refuse(`${Array.isArray(value) ? 'an array' : 'an object'} holding a function${where}, but only plain objects and arrays can hold functions for tests`);
      }

      return copied;
    }

    if (Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype) {
      const copy: unknown[] = [];

      check.copies.set(value, copy);

      for (const [index, item] of value.entries()) {
        copy.push(copyValue(item, [...path, index], check, inside));
      }

      return copy;
    }

    if (isPlainObject(value)) {
      const copy = Object.create(null) as Record<string, unknown>;

      check.copies.set(value, copy);

      for (const [key, item] of Object.entries(value)) {
        copy[key] = copyValue(item, [...path, key], check, inside);
      }

      return copy;
    }

    if (value instanceof Map && Object.getPrototypeOf(value) === Map.prototype) {
      const copy = new Map<unknown, unknown>();

      check.copies.set(value, copy);

      for (const [key, item] of value) {
        copy.set(copyValue(key, path, check, 'a Map'), copyValue(item, path, check, 'a Map'));
      }

      return copy;
    }

    if (value instanceof Set && Object.getPrototypeOf(value) === Set.prototype) {
      const copy = new Set<unknown>();

      check.copies.set(value, copy);

      for (const item of value) {
        copy.add(copyValue(item, path, check, 'a Set'));
      }

      return copy;
    }
  }

  let clone: unknown;

  try {
    clone = deserialize(serialize(value));
  } catch (cause) {
    if (typeof value === 'object' && value !== null) {
      throw check.refuse(`${describe(value)}${where}, which can't be copied to ${check.to}. Put its data in a plain object`);
    }

    throw check.refuse(`a value${where} that can't be copied to ${check.to}: ${errorMessage(cause)}`);
  }

  if (typeof value === 'object' && value !== null) {
    if (Object.getPrototypeOf(clone) !== Object.getPrototypeOf(value)) {
      throw check.refuse(`${describe(value)}${where}, which loses its class when it's copied to ${check.to}. Put its data in a plain object`);
    }

    check.copies.set(value, value);
  }

  return value;
}

function reachesFunction(value: unknown, seen: Set<object>): boolean {
  if (typeof value === 'function') {
    return true;
  }

  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return false;
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => reachesFunction(item, seen));
  }

  if (value instanceof Map) {
    return [...value].some(([key, item]) => reachesFunction(key, seen) || reachesFunction(item, seen));
  }

  if (value instanceof Set) {
    return [...value].some((item) => reachesFunction(item, seen));
  }

  return isPlainObject(value) && Object.values(value).some((item) => reachesFunction(item, seen));
}

function pathLabel(path: ValuePath): string {
  return path
    .map((key, index) => {
      if (typeof key === 'number') {
        return `[${key}]`;
      }

      return index === 0 ? key : `.${key}`;
    })
    .join('');
}

function describe(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }

  if (Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype) {
    return 'an array';
  }

  if (typeof value !== 'object') {
    return `a ${typeof value}`;
  }

  const name: unknown = Reflect.getPrototypeOf(value)?.constructor?.name;

  return typeof name === 'string' && name !== '' ? `an instance of ${name}` : 'an object with a prototype';
}

function encode(value: unknown): string {
  return serialize(value).toString('base64');
}

function decode(data: string): unknown {
  return deserialize(Buffer.from(data, 'base64'));
}

function errorReply(thrown: unknown): ServiceReply {
  try {
    const properties: Record<string, unknown> =
      thrown instanceof Error
        ? Object.fromEntries(
            (
              [...Object.entries(thrown), ['name', thrown.name], ['message', thrown.message], ['stack', thrown.stack]] as [string, unknown][]
            ).filter(([, value]) => {
              try {
                serialize(value);
                return true;
              } catch {
                return false;
              }
            }),
          )
        : {};

    try {
      return { error: encode(thrown), properties: encode(properties) };
    } catch {
      return { error: encode(new Error(errorMessage(thrown))), properties: encode(properties) };
    }
  } catch {
    return { error: encode(new Error("the service function threw an error that can't be read")), properties: encode({}) };
  }
}

export function copyServiceValues(wire: ServiceWire, caller: ServiceCaller): Readonly<Record<string, unknown>> {
  const data = decode(wire.data);
  const values = isPlainObject(data) ? data : {};

  for (const name of wire.hiddenNames ?? []) {
    if (name in Object.prototype) {
      Object.defineProperty(values, name, { value: undefined, enumerable: false, configurable: true });
    }
  }

  for (const [index, path] of wire.functions.entries()) {
    const parent = path.slice(0, -1).reduce<unknown>((value, key) => {
      const holder = Object(value) as object;
      return Object.hasOwn(holder, key) ? Reflect.get(holder, key) : undefined;
    }, values);

    Reflect.set(Object(parent), String(path.at(-1)), serviceFunction(index, `services.${pathLabel(path)}()`, caller));
  }

  return values;
}

function serviceFunction(index: number, label: string, caller: ServiceCaller): (...args: unknown[]) => Promise<unknown> {
  return async (...args) => {
    const callSite = new Error();

    const copy = copyValue(args, ['arguments'], {
      to: 'the service',
      refuse: (problem) => new TestError('INVALID_ARGUMENT', `${label} was passed ${problem}`),
      copies: new Map(),
    });

    const reply = await caller(index, encode(copy));

    if ('result' in reply) {
      return decode(reply.result);
    }

    const thrown = decode(reply.error);
    const error = thrown instanceof Error ? Object.assign(thrown, decode(reply.properties)) : new Error(String(thrown));

    error.message = `${label} failed: ${error.message}`;

    const frames = (stack: string | undefined): string[] => (stack ?? '').split('\n').filter((line) => line.trimStart().startsWith('at '));

    error.stack = [
      `${error.name}: ${error.message}`,
      ...frames(thrown instanceof Error ? thrown.stack : undefined),
      ...frames(callSite.stack),
    ].join('\n');

    throw error;
  };
}
