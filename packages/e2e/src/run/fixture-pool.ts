import { planAttempt, type FixtureInputs, type FixturePlan, type FixtureUser, type PlannedFixture } from '../collect/fixture-plan.ts';
import type { FixtureDefinition, RegisteredTest, TestBody, TestHook } from '../collect/registry.ts';
import { HELD_FIXTURES, type BuiltInTarget } from '../collect/built-ins.ts';
import { withHeldOverrides, type HeldOverrides } from './test-context.ts';
import { pollLineage, type PollLineage } from '../expect/poll-scope.ts';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';

export type BuiltInReader = (name: string) => unknown;

export function attemptBuiltIns(fixtures: object): BuiltInReader {
  return (name) => Reflect.get(fixtures, name) as unknown;
}

export function attemptlessBuiltIns(target: BuiltInTarget, services: Readonly<Record<string, unknown>>, unavailable: (name: string) => Error): BuiltInReader {
  return (name) => {
    if (name === 'platform') return target.platform;
    if (name === 'services') return services;
    throw unavailable(name);
  };
}

export interface FixtureTeardown {
  readonly name: string;
  run(): Promise<void>;
}

function startFixture(
  definition: FixtureDefinition,
  fixtures: object,
  accept: (value: unknown, teardown: FixtureTeardown) => boolean,
  outlivesTest = false,
): Promise<void> {
  const { name } = definition;
  let ready!: () => void;
  let failed!: (cause: unknown) => void;
  const provided = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let used = false;
  let misuse: ConfigurationError | undefined;
  const polls: PollLineage = pollLineage({ outlivesTest });
  const use = (value: unknown): Promise<void> => {
    if (used) {
      misuse = new ConfigurationError(
        'TEST_SETUP_FAILED',
        `fixture "${name}" called use() twice; a fixture hands one value per instance`,
      );
      const rejected = Promise.reject(misuse);
      rejected.catch(() => undefined);
      return rejected;
    }
    used = true;
    const teardown: FixtureTeardown = {
      name,
      run: async () => {
        polls.handOver();
        release();
        await run;
        if (misuse !== undefined) throw misuse;
      },
    };
    if (!accept(value, teardown)) {
      release();
    }
    ready();
    return released;
  };
  const run = Promise.resolve()
    .then(() => polls.run(() => definition.fn(fixtures, use)))
    .then(
      () => {
        if (!used) {
          failed(
            new ConfigurationError(
              'TEST_SETUP_FAILED',
              `fixture "${name}" returned without calling use(); a fixture awaits use(value) to hand its value over`,
            ),
          );
        }
      },
      (cause: unknown) => {
        failed(cause);
        throw cause;
      },
    );
  run.catch(() => undefined);
  return provided;
}

interface WorkerInstance {
  readonly inputs: readonly Promise<unknown>[];
  readonly instance: Promise<{ readonly value: unknown }>;
}

export class WorkerFixturePool {
  private readonly instances = new Map<FixtureDefinition | string, readonly WorkerInstance[]>();
  private readonly active: FixtureTeardown[] = [];
  private closed = false;

  readonly builtIn: BuiltInReader;

  constructor(target: BuiltInTarget, services: Readonly<Record<string, unknown>> = {}) {
    this.builtIn = attemptlessBuiltIns(target, services, (name) => new Error(`a worker fixture reached the test fixture "${name}"`));
  }

  acquire(definition: FixtureDefinition, inputs: readonly Promise<unknown>[], fixtures: object): Promise<{ readonly value: unknown }> {
    const key = definition.identity ?? definition;
    const known = this.instances.get(key) ?? [];
    const same = known.find((entry) => entry.inputs.length === inputs.length && entry.inputs.every((input, index) => input === inputs[index]));
    if (same !== undefined) return same.instance;
    let value: unknown;
    const instance = startFixture(definition, fixtures, (provided, teardown) => {
      if (this.closed) return false;
      value = provided;
      this.active.push(teardown);
      return true;
    }, true).then(() => ({ value }));
    const entry: WorkerInstance = { inputs, instance };
    this.instances.set(key, [...known, entry]);
    instance.catch(() => {
      const left = this.instances.get(key)?.filter((other) => other !== entry);
      if (left === undefined) return;
      if (left.length === 0) this.instances.delete(key);
      else this.instances.set(key, left);
    });
    return instance;
  }

  close(): readonly FixtureTeardown[] {
    this.closed = true;
    this.instances.clear();
    return this.active.splice(0).toReversed();
  }
}

type BoundUser = FixtureUser & { readonly fn: TestBody };

export interface BoundFixtures {
  setUp(starting?: (fixture: string) => void): Promise<void>;
  call(user: BoundUser): void | Promise<void>;
  ready(user: FixtureUser): boolean;
  teardowns(): readonly FixtureTeardown[];
}

export interface BindOptions {
  readonly plan: FixturePlan;
  readonly builtIns: BuiltInReader;
  readonly pool: WorkerFixturePool;
  readonly signal?: AbortSignal | undefined;
}

export function bindFixtures(options: BindOptions): BoundFixtures {
  const { plan, builtIns, pool, signal } = options;
  const provided = new Map<FixtureDefinition, unknown>();
  const workerInstances = new Map<FixtureDefinition, Promise<unknown>>();
  const contexts: { readonly held: readonly (FixtureDefinition | undefined)[]; readonly context: object }[] = [];
  const ownContext = (inputs: FixtureInputs, builtIn: BuiltInReader): unknown => {
    const held = HELD_FIXTURES.map((name) => {
      const definition = inputs.get(name);
      return definition !== undefined && provided.has(definition) ? definition : undefined;
    });
    const context = builtIn('context');
    if (held.every((definition) => definition === undefined) || typeof context !== 'object' || context === null) return context;
    const known = contexts.find((each) => each.held.every((definition, index) => definition === held[index]));
    if (known !== undefined) return known.context;
    const overrides: HeldOverrides = {};
    HELD_FIXTURES.forEach((name, index) => {
      const definition = held[index];
      if (definition !== undefined) overrides[name] = provided.get(definition);
    });
    const made = withHeldOverrides(context, overrides);
    contexts.push({ held, context: made });
    return made;
  };
  const receive = (inputs: FixtureInputs, builtIn: BuiltInReader): object => {
    const fixtures = {};
    for (const [name, definition] of inputs) {
      const read = name === 'context' ? () => ownContext(inputs, builtIn) : () => builtIn(name);
      Object.defineProperty(fixtures, name, definition === undefined ? { enumerable: true, get: read } : { enumerable: true, value: provided.get(definition) });
    }
    return fixtures;
  };
  const inputsOf = (user: FixtureUser): FixtureInputs => {
    const inputs = plan.inputs.get(user);
    if (inputs === undefined) throw new Error('the fixture plan does not cover this test body or hook');
    return inputs;
  };

  const active: FixtureTeardown[] = [];
  let abandoned = signal?.aborted === true;
  const abandon = (): void => {
    abandoned = true;
  };
  if (!abandoned) signal?.addEventListener('abort', abandon, { once: true });
  const requireActive = (): void => {
    if (abandoned) throw new ConfigurationError('TEST_SETUP_FAILED', 'fixture setup ended after the attempt was abandoned');
  };

  const setUpOne = async ({ definition, scope, inputs }: PlannedFixture): Promise<void> => {
    if (scope === 'worker') {
      const chained = [...inputs.values()].flatMap((input) => {
        const instance = input === undefined ? undefined : workerInstances.get(input);
        return instance === undefined ? [] : [instance];
      });
      const instance = pool.acquire(definition, chained, receive(inputs, (name) => pool.builtIn(name)));
      workerInstances.set(definition, instance);
      const { value } = await instance;
      if (!abandoned) provided.set(definition, value);
      return;
    }
    await startFixture(definition, receive(inputs, builtIns), (value, teardown) => {
      if (abandoned) return false;
      provided.set(definition, value);
      active.push(teardown);
      return true;
    });
  };

  return {
    async setUp(starting): Promise<void> {
      requireActive();
      for (const planned of plan.order) {
        starting?.(planned.definition.name);
        await setUpOne(planned);
        requireActive();
      }
    },
    call: (user) => user.fn(receive(inputsOf(user), builtIns)),
    ready: (user) => {
      const inputs = inputsOf(user);
      return user.names.every((name) => {
        const definition = inputs.get(name);
        return definition === undefined || provided.has(definition);
      });
    },
    teardowns(): readonly FixtureTeardown[] {
      abandon();
      signal?.removeEventListener('abort', abandon);
      return active.toReversed();
    },
  };
}

export interface AttemptFixturesOptions {
  readonly builtIns: object;
  readonly pool: WorkerFixturePool;
  readonly signal: AbortSignal;
}

export interface AttemptHooks {
  readonly beforeEach: readonly TestHook[];
  readonly afterEach: readonly TestHook[];
}

function fixtureSetup(fixture: string): string {
  return `the fixture "${fixture}" setup`;
}

export interface AttemptCleanup {
  readonly label: string;
  run(): void | Promise<void>;
}

export interface TestAttemptFixtures {
  run(running: (phase: 'beforeEach' | 'body', owner: string) => void, signal: AbortSignal): Promise<void>;
  cleanup(): readonly AttemptCleanup[];
}

export function planAttemptFixtures(
  target: BuiltInTarget,
  test: RegisteredTest,
  hooks: AttemptHooks,
): { open(options: AttemptFixturesOptions): TestAttemptFixtures } {
  const plan = planAttempt(target, test, [...hooks.beforeEach, ...hooks.afterEach]);
  return {
    open({ builtIns, pool, signal }) {
      const bound = bindFixtures({ plan, builtIns: attemptBuiltIns(builtIns), pool, signal });
      return {
        async run(running, stop) {
          running('beforeEach', 'the beforeEach hook');
          await bound.setUp((fixture) => running('beforeEach', fixtureSetup(fixture)));
          stop.throwIfAborted();
          for (const hook of hooks.beforeEach) {
            running('beforeEach', 'the beforeEach hook');
            await bound.call(hook);
            stop.throwIfAborted();
          }
          running('body', 'the test body');
          await bound.call(test);
        },
        cleanup: () => [
          ...hooks.afterEach.filter((hook) => bound.ready(hook)).map((hook) => ({ label: `${hook.kind} hook`, run: () => bound.call(hook) })),
          ...bound.teardowns().map((teardown) => ({ label: `fixture "${teardown.name}" teardown`, run: teardown.run })),
        ],
      };
    },
  };
}
