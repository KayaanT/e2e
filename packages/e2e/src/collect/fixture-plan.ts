import { BUILT_IN_NAMES, HELD_FIXTURES, builtInScope, unknownFixtureMessage, type BuiltInTarget } from './built-ins.ts';
import type { FixtureScope } from '../types/fixtures.ts';
import type { SourceLocation } from '@e2e-dev/core/lib/internal/source';
import { FixtureUseError } from './fixture-errors.ts';
import type { FixtureDefinition, RegisteredHook, RegisteredTest, SuiteHook, TestHook } from './registry.ts';

export type FixtureUser = (Pick<RegisteredTest, 'kind' | 'titlePath'> | Pick<RegisteredHook, 'kind'>) & {
  readonly names: readonly string[];
  readonly source?: SourceLocation | undefined;
};

export function describeUser(user: Pick<RegisteredTest, 'kind' | 'titlePath'> | Pick<RegisteredHook, 'kind'>): string {
  if (!('titlePath' in user)) return `${user.kind} hook`;
  return `${user.kind === 'setup' ? 'setup test' : 'test'} ${JSON.stringify(user.titlePath.join(' > '))}`;
}

export function describeFixture(name: string, scope: FixtureScope | undefined): string {
  return `${scope === 'worker' ? 'worker fixture' : 'fixture'} "${name}"`;
}

export type FixtureInputs = ReadonlyMap<string, FixtureDefinition | undefined>;

export interface PlannedFixture {
  readonly definition: FixtureDefinition;
  readonly scope: FixtureScope;
  readonly inputs: FixtureInputs;
}

export interface FixturePlan {
  readonly order: readonly PlannedFixture[];
  readonly inputs: ReadonlyMap<FixtureUser, FixtureInputs>;
}

function isHeld(name: string): name is (typeof HELD_FIXTURES)[number] {
  return (HELD_FIXTURES as readonly string[]).includes(name);
}

const SCOPE_RULE = 'beforeAll, afterAll, and worker fixtures see worker fixtures only, since a test fixture is set up for one test. Use it in beforeEach, or save the state it builds with test.setup()';

class Planner {
  readonly inputs = new Map<FixtureDefinition, FixtureInputs>();
  private readonly state = new Map<FixtureDefinition, 'visiting' | 'done'>();

  constructor(
    private readonly chain: readonly FixtureDefinition[],
    private readonly targetName?: string,
  ) {}

  declared(name: string, from?: FixtureDefinition): FixtureDefinition | undefined {
    const before = from !== undefined && from.name === name ? this.chain.slice(0, this.chain.indexOf(from)) : this.chain;
    return before.findLast((definition) => definition.name === name);
  }

  scopeOf(definition: FixtureDefinition): FixtureScope {
    return definition.scope ?? 'test';
  }

  autoOf(definition: FixtureDefinition): boolean {
    return definition.auto ?? false;
  }

  private onTarget(): string {
    return this.targetName === undefined ? '' : ` on target "${this.targetName}"`;
  }

  resolve(name: string, what: string, source: SourceLocation | undefined, scope: FixtureScope, from?: FixtureDefinition): FixtureDefinition | undefined {
    const builtIn = builtInScope(name);
    const definition = this.declared(name, from);
    const visible = this.chain.filter((each) => from === undefined || each.layer <= from.layer);
    if (definition === undefined && builtIn === undefined) {
      const available = [...new Set([...BUILT_IN_NAMES, ...visible.filter((each) => each !== from).map((each) => each.name)])].toSorted();
      throw new FixtureUseError(`${what} names "${name}": ${unknownFixtureMessage(this.targetName, name, available)}`, source);
    }
    if (definition !== undefined && builtIn === undefined && !visible.some((each) => each.name === name)) {
      throw new FixtureUseError(
        `${what} names "${name}", which a later test.extend() declares: a fixture sees the fixtures of its own extend() call and of the ones before it`,
        source,
      );
    }
    if (scope === 'worker' && (definition === undefined ? builtIn : this.scopeOf(definition)) === 'test') {
      throw new FixtureUseError(`${what} names "${name}", a test fixture${this.onTarget()}: ${SCOPE_RULE}`, source);
    }
    return definition;
  }

  resolveAll(names: readonly string[], what: string, source: SourceLocation | undefined, scope: FixtureScope, from?: FixtureDefinition): FixtureInputs {
    const inputs = new Map(names.map((name) => [name, this.resolve(name, what, source, scope, from)] as const));
    if (!inputs.has('context') || inputs.get('context') !== undefined) return inputs;
    if (from !== undefined && isHeld(from.name)) return inputs;
    for (const name of HELD_FIXTURES) {
      const declared = this.declared(name, from);
      if (inputs.has(name) || declared === undefined) continue;
      if (from !== undefined && this.needs(declared, from)) continue;
      inputs.set(name, this.resolve(name, what, source, scope, from));
    }
    return inputs;
  }

  private needs(definition: FixtureDefinition, dependency: FixtureDefinition, seen = new Set<FixtureDefinition>()): boolean {
    if (definition === dependency) return true;
    if (seen.has(definition)) return false;
    seen.add(definition);
    const named = definition.names.flatMap((name) => this.declared(name, definition) ?? []);
    if (named.some((each) => this.needs(each, dependency, seen))) return true;
    if (!definition.names.includes('context') || this.declared('context', definition) !== undefined || isHeld(definition.name)) return false;
    return HELD_FIXTURES.some((name) => {
      const held = this.declared(name, definition);
      return held !== undefined && !definition.names.includes(name) && !this.needs(held, definition) && this.needs(held, dependency, seen);
    });
  }

  visit(definition: FixtureDefinition, path: readonly FixtureDefinition[] = []): void {
    const state = this.state.get(definition);
    if (state === 'done') return;
    if (state === 'visiting') {
      const cycle = [...path.slice(path.indexOf(definition)), definition].map((each) => `"${each.name}"`).join(' -> ');
      throw new FixtureUseError(`fixtures depend on each other in a cycle: ${cycle}. A fixture cannot name one that needs it`, definition.source);
    }
    this.state.set(definition, 'visiting');
    this.autoOf(definition);
    const scope = this.scopeOf(definition);
    const inputs = this.resolveAll(definition.names, describeFixture(definition.name, scope), definition.source, scope, definition);
    for (const dependency of inputs.values()) if (dependency !== undefined) this.visit(dependency, [...path, definition]);
    this.state.set(definition, 'done');
    this.inputs.set(definition, inputs);
  }
}

export function checkDeclaredFixtures(chain: readonly FixtureDefinition[], added: readonly FixtureDefinition[]): void {
  const planner = new Planner(chain);
  for (const definition of added) planner.visit(definition);
}

interface PlanRequest {
  readonly target: BuiltInTarget;
  readonly chain: readonly FixtureDefinition[];
  readonly scope: FixtureScope;
  readonly users: readonly FixtureUser[];
}

function planFixtures(request: PlanRequest): FixturePlan {
  const { target, chain, scope, users } = request;
  const planner = new Planner(chain, target.name);
  const stands = (definition: FixtureDefinition): boolean => planner.declared(definition.name) === definition;
  const roots = new Set(chain.filter((definition) => stands(definition) && planner.autoOf(definition) && (scope === 'test' || planner.scopeOf(definition) === 'worker')));
  const inputs = new Map<FixtureUser, FixtureInputs>();
  for (const user of users) {
    const what = describeUser(user);
    const resolved = planner.resolveAll(user.names, what, user.source, scope);
    inputs.set(user, resolved);
    for (const definition of resolved.values()) if (definition !== undefined) roots.add(definition);
  }
  for (const definition of roots) planner.visit(definition);

  const order: PlannedFixture[] = [];
  const placed = new Map<FixtureDefinition, PlannedFixture>();
  const place = (definition: FixtureDefinition): PlannedFixture => {
    const known = placed.get(definition);
    if (known !== undefined) return known;
    const own = planner.inputs.get(definition) ?? new Map<string, undefined>();
    for (const dependency of own.values()) if (dependency !== undefined) place(dependency);
    const planned: PlannedFixture = { definition, scope: planner.scopeOf(definition), inputs: own };
    placed.set(definition, planned);
    order.push(planned);
    return planned;
  };
  for (const definition of chain) if (planner.inputs.has(definition)) place(definition);
  return { order, inputs };
}

export function planAttempt(
  target: BuiltInTarget,
  test: Pick<RegisteredTest, 'kind' | 'titlePath' | 'names' | 'source' | 'fixtures'>,
  hooks: readonly TestHook[],
): FixturePlan {
  return planFixtures({ target, chain: test.fixtures, scope: 'test', users: [...hooks, test] });
}

export function planSuiteHook(target: BuiltInTarget, hook: SuiteHook): FixturePlan {
  return planFixtures({ target, chain: hook.fixtures, scope: 'worker', users: [hook] });
}
