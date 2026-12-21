import type { RedactedNode } from '../agent/observation.ts';
import { containerKey, describeTarget, parentsOf } from '../agent/actions.ts';
import type { TracePosition, TraceTargetDescriptor } from './trace.ts';

export const REPLAY_POLICY_VERSION = 'conservative/6';

export const MAIN_LIST_SHARE = 0.5;

export type RelocationFailure = 'target-not-found' | 'target-ambiguous';

export type RelocationResult =
  | { readonly kind: 'found'; readonly id: string }
  | { readonly kind: 'failed'; readonly failure: 'target-not-found' }
  | { readonly kind: 'failed'; readonly failure: 'target-ambiguous'; readonly candidates: readonly string[]; readonly twinLeft?: true };

export type DescriptorField = keyof TraceTargetDescriptor;

interface DescribedNode {
  readonly id: string;
  readonly descriptor: TraceTargetDescriptor;
}

const IDENTITY_FIELDS: readonly DescriptorField[] = ['role', 'name', 'testId', 'placeholder', 'inputPurpose'];

const IDENTITY_FIELDS_WITH_TEXT: readonly DescriptorField[] = [...IDENTITY_FIELDS, 'text'];

function isAnonymous(descriptor: TraceTargetDescriptor): boolean {
  return (
    descriptor.testId === undefined &&
    descriptor.name === undefined &&
    descriptor.text === undefined &&
    descriptor.placeholder === undefined
  );
}

export function isRelocatableDescriptor(descriptor: TraceTargetDescriptor): boolean {
  return !isAnonymous(descriptor) || (descriptor.role !== undefined && isPlaced(descriptor));
}

function isPlaced(descriptor: TraceTargetDescriptor): boolean {
  const { position } = descriptor;
  return position !== undefined && (position.of === 1 || descriptor.within !== undefined);
}

function withoutTestId(descriptor: TraceTargetDescriptor): TraceTargetDescriptor {
  const { testId: _testId, ...semantic } = descriptor;
  return semantic;
}

export interface DescriptorTier {
  readonly kind: 'strict' | 'semantic' | 'shape';
  readonly descriptor: TraceTargetDescriptor;
}

export function descriptorTiers(descriptor: TraceTargetDescriptor): readonly DescriptorTier[] {
  if (!isRelocatableDescriptor(descriptor)) return [];
  const strict: DescriptorTier = { kind: 'strict', descriptor };
  if (descriptor.testId === undefined) return [strict];
  const semantic = withoutTestId(descriptor);
  if (isRelocatableDescriptor(semantic) && !isAnonymous(semantic)) return [strict, { kind: 'semantic', descriptor: semantic }];
  const shape = testIdShape(descriptor.testId);
  return shape === undefined ? [strict] : [strict, { kind: 'shape', descriptor: { ...descriptor, testId: shape } }];
}

export function tierView(tier: DescriptorTier, candidate: TraceTargetDescriptor): TraceTargetDescriptor | undefined {
  if (tier.kind !== 'shape') return candidate;
  return descriptorTiers(candidate).find((rung) => rung.kind === 'shape')?.descriptor;
}

function matchesByPlace(tier: DescriptorTier): boolean {
  return tier.kind === 'shape' || isAnonymous(tier.descriptor);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const MINTED_TEST_ID_PART: readonly RegExp[] = [
  /^(?=.*\d)(?=.*[a-f])[0-9a-f]{8,}$/i,
  /^(?=(?:\D*\d){2})(?=.*[A-Za-z])[A-Za-z0-9]{8,}$/,
  /^1[5-9]\d{8}(?:\d{3})?$/,
];

function testIdShape(testId: string): string | undefined {
  const shape = testId
    .replace(UUID, '#')
    .split(/([-_:./]+)/)
    .map((part, index) => (index % 2 === 0 && MINTED_TEST_ID_PART.some((pattern) => pattern.test(part)) ? '#' : part))
    .join('');
  return shape === testId ? undefined : shape;
}

export function fieldsEqual(
  recorded: TraceTargetDescriptor,
  candidate: TraceTargetDescriptor,
  fields: readonly DescriptorField[],
): boolean {
  return fields.every((field) => recorded[field] === undefined || candidate[field] === recorded[field]);
}

function fieldsIdentical(
  recorded: TraceTargetDescriptor,
  candidate: TraceTargetDescriptor,
  fields: readonly DescriptorField[],
): boolean {
  return fields.every((field) => candidate[field] === recorded[field]);
}

const projections = new WeakMap<ReadonlyMap<string, RedactedNode>, readonly DescribedNode[]>();

function describeNodes(nodes: ReadonlyMap<string, RedactedNode>): readonly DescribedNode[] {
  const cached = projections.get(nodes);
  if (cached !== undefined) return cached;
  const described: DescribedNode[] = [];
  for (const [id, node] of nodes) {
    const descriptor = describeTarget(node);
    if (descriptor !== undefined) described.push({ id, descriptor });
  }
  projections.set(nodes, described);
  return described;
}

export function relocateDescriptor(
  descriptor: TraceTargetDescriptor,
  nodes: ReadonlyMap<string, RedactedNode>,
): RelocationResult {
  const { ids: matches, tier } = matchingIds(descriptor, nodes);
  if (tier === undefined) return { kind: 'failed', failure: 'target-not-found' };
  const { position } = descriptor;
  const toldByText =
    matches.length === 1 &&
    descriptor.name === undefined &&
    descriptor.testId !== undefined &&
    descriptor.text !== undefined &&
    descriptor.twinsWithoutTestId !== true &&
    describeNodes(nodes).find((candidate) => candidate.id === matches[0])?.descriptor.text === descriptor.text;
  const countedNamed =
    tier.kind === 'strict' && position !== undefined && position.of > 1 && !toldByText && !descriptorTiers(descriptor).some(matchesByPlace);
  const twinned = descriptor.countedOnEarlierLook !== true && (countedNamed || (tier.kind === 'semantic' && descriptor.twinsWithoutTestId === true));
  const alone = matchesByPlace(tier) ? position?.of === 1 : !twinned;
  if (matches.length === 1 && alone) return { kind: 'found', id: matches[0]! };
  const positioned = position !== undefined && position.of === matches.length ? matches[position.index] : undefined;
  if (positioned !== undefined) return { kind: 'found', id: positioned };
  return { kind: 'failed', failure: 'target-ambiguous', candidates: matches, ...(matches.length === 1 && twinned ? { twinLeft: true } : {}) };
}

function matchingIds(
  descriptor: TraceTargetDescriptor,
  nodes: ReadonlyMap<string, RedactedNode>,
): { readonly ids: readonly string[]; readonly tier?: DescriptorTier } {
  for (const tier of descriptorTiers(descriptor)) {
    if (tier.kind === 'shape' && !isPlaced(descriptor)) continue;
    const matches = tierMatches(tier, nodes, descriptor.within);
    if (matches.length > 0) return { ids: matches, tier };
  }
  return { ids: [] };
}

function tierMatches(tier: DescriptorTier, nodes: ReadonlyMap<string, RedactedNode>, within: string | undefined): string[] {
  const candidates = describeNodes(nodes);
  let parents: ReadonlyMap<string, string> | undefined;
  const recorded = tier.descriptor;
  const equal = isAnonymous(recorded) ? fieldsIdentical : fieldsEqual;
  const fields = recorded.testId === undefined && recorded.name === undefined ? IDENTITY_FIELDS_WITH_TEXT : IDENTITY_FIELDS;
  return candidates
    .filter((candidate) => {
      const view = tierView(tier, candidate.descriptor);
      if (view === undefined || !equal(recorded, view, fields)) return false;
      if (within === undefined) return true;
      parents ??= parentsOf(nodes);
      return containerKey(candidate.id, nodes, parents) === within;
    })
    .map((candidate) => candidate.id);
}

export function relocationGroupCounter(
  descriptor: TraceTargetDescriptor,
  nodes: ReadonlyMap<string, RedactedNode>,
): ((current: ReadonlyMap<string, RedactedNode>, eligible: (node: RedactedNode | undefined) => boolean) => number) | undefined {
  const { tier } = matchingIds(descriptor, nodes);
  if (tier === undefined) return undefined;
  return (current, eligible) => tierMatches(tier, current, descriptor.within).filter((id) => eligible(current.get(id))).length;
}

export function matchedTierRank(descriptor: TraceTargetDescriptor, nodes: ReadonlyMap<string, RedactedNode>): number | undefined {
  const { tier } = matchingIds(descriptor, nodes);
  return tier === undefined ? undefined : descriptorTiers(descriptor).findIndex((rung) => rung.kind === tier.kind);
}

export function hasTwinsWithoutTestId(
  node: RedactedNode,
  within: string | undefined,
  nodes: ReadonlyMap<string, RedactedNode>,
): boolean {
  const described = describeTarget(node);
  if (described === undefined) return false;
  const semantic = descriptorTiers(described).find((tier) => tier.kind === 'semantic');
  return semantic !== undefined && tierMatches(semantic, nodes, within).length > 1;
}

const MAX_POSITIONED_TWINS = 1000;

export function describePosition(
  node: RedactedNode,
  within: string | undefined,
  nodes: ReadonlyMap<string, RedactedNode>,
): TracePosition | undefined {
  const described = describeTarget(node);
  if (described === undefined || (described.role === undefined && isAnonymous(described))) return undefined;
  const probe = { ...described, ...(within === undefined ? {} : { within }), position: { index: 0, of: 1 } };
  const tiers = descriptorTiers(probe);
  const loosest = tiers[tiers.length - 1];
  if (loosest === undefined) return undefined;
  const byPlace = matchesByPlace(loosest);
  const ids = byPlace ? tierMatches(loosest, nodes, within) : matchingIds(probe, nodes).ids;
  if (ids.length < (byPlace ? 1 : 2) || ids.length > MAX_POSITIONED_TWINS) return undefined;
  const index = ids.indexOf(node.ref.id);
  return index === -1 ? undefined : { index, of: ids.length };
}
