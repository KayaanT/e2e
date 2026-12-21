import { describeValue } from '@e2e-dev/core/lib/config/validate';
import { CollectionError } from '@e2e-dev/core/lib/internal/errors';
import { unknownKeyMessage } from '@e2e-dev/core/lib/internal/options';
import type { GroupNode, ModuleRegistration } from './registry.ts';

export function checkParallel(api: string, value: unknown, serial: boolean): asserts value is boolean | undefined {
  if (value === undefined) return;
  if (typeof value !== 'boolean') {
    throw new CollectionError(`${api}: parallel must be true or false, got ${describeValue(value)}`);
  }
  if (serial) {
    throw new CollectionError(`${api}: parallel cannot be set on a serial group, which runs as one unit on one worker`);
  }
}

export function configuredParallel(options: unknown, current: boolean | undefined, serial: boolean): boolean | undefined {
  const api = 'describe.configure()';
  if (typeof options !== 'object' || options === null) throw new CollectionError(`${api} takes an options object, e.g. { parallel: true }`);
  if ('mode' in options) {
    throw new CollectionError(`${api} takes no mode: use { parallel: true } for 'parallel', { parallel: false } for 'default', and describe(title, { serial: true }, fn) for 'serial'`);
  }
  const unknown = unknownKeyMessage(api, options, ['parallel']);
  if (unknown !== undefined) throw new CollectionError(unknown);
  const { parallel } = options as { parallel?: unknown };
  checkParallel(api, parallel, serial);
  if (parallel !== undefined && current !== undefined) throw new CollectionError(`${api}: parallel is already set for this scope`);
  return parallel;
}

export function checkParallelNesting(groups: readonly GroupNode[], fileParallel: boolean | undefined): void {
  for (const group of groups) {
    if (group.parallel !== true) continue;
    const around: GroupNode[] = [];
    for (let parent = group.parent; parent !== undefined; parent = parent.parent) around.push(parent);
    const where = `describe ${JSON.stringify(group.title)}`;
    if (around.some((parent) => parent.serial)) {
      throw new CollectionError(`${where}: parallel: true cannot be set inside a serial group, which runs as one unit on one worker`);
    }
    if (fileParallel === false || around.some((parent) => parent.parallel === false)) {
      throw new CollectionError(`${where}: parallel: true cannot be set inside a scope with parallel: false, which runs in order on one worker`);
    }
  }
}

export interface ParallelPlacement {
  readonly declared: boolean;
  readonly ordered: string | undefined;
  readonly suiteHooks: boolean;
}

function orderedScopes(
  groups: readonly GroupNode[],
  serialKeyOf: (group: GroupNode) => string,
): (GroupNode | string)[] {
  const ordered = groups.find((group) => group.serial || group.parallel === false);
  const serialRoot = groups.find((group) => group.serial);
  const serial = serialRoot === undefined ? undefined : serialKeyOf(serialRoot);
  return [ordered, serial].filter((scope) => scope !== undefined);
}

function groupsAround(group: GroupNode | undefined): GroupNode[] {
  const groups: GroupNode[] = [];
  for (let around = group; around !== undefined; around = around.parent) groups.unshift(around);
  return groups;
}

export function parallelPlacements(
  registration: ModuleRegistration,
  serialKeyOf: (group: GroupNode) => string,
): (groups: readonly GroupNode[]) => ParallelPlacement {
  const hooked = new Set(
    registration.hooks.filter((hook) => hook.kind === 'beforeAll' || hook.kind === 'afterAll').map((hook) => hook.group),
  );
  const merged = new Map<GroupNode | string, GroupNode | string>();
  const unitOf = (scope: GroupNode | string): GroupNode | string => {
    const next = merged.get(scope);
    return next === undefined ? scope : unitOf(next);
  };
  const declaredIn = (groups: readonly GroupNode[]): boolean => registration.parallel === true || groups.some((group) => group.parallel === true);
  const inOrder = new Set<GroupNode | string>();
  for (const test of registration.tests) {
    const groups = groupsAround(test.group);
    const [first, ...rest] = orderedScopes(groups, serialKeyOf).map(unitOf);
    for (const scope of rest) {
      if (scope === first) continue;
      merged.set(scope, first!);
      if (inOrder.has(scope)) inOrder.add(first!);
    }
    if (first !== undefined && !declaredIn(groups)) inOrder.add(first);
  }
  const names = new Map<GroupNode | string, string>();
  const orderedUnit = (scope: GroupNode | string | undefined): string | undefined => {
    if (registration.parallel === false) return 'file';
    if (scope === undefined) return undefined;
    const existing = names.get(scope);
    if (existing !== undefined) return existing;
    const name = `group-${names.size}`;
    names.set(scope, name);
    return name;
  };
  return (groups) => {
    const [scope] = orderedScopes(groups, serialKeyOf);
    const unit = scope === undefined ? undefined : unitOf(scope);
    return {
      declared: unit === undefined ? declaredIn(groups) : !inOrder.has(unit),
      ordered: orderedUnit(unit),
      suiteHooks: hooked.has(undefined) || groups.some((group) => hooked.has(group)),
    };
  };
}
