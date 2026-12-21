import type { JSONSchema7 } from 'ai';

type JudgmentVerdict = 'holds' | 'fails' | 'inconclusive';

const JUDGMENT_VERDICTS: readonly JudgmentVerdict[] = ['holds', 'fails', 'inconclusive'];

interface JudgmentResponse {
  readonly protocolVersion: 'agent-judgment-2';
  readonly explanation: string;
  readonly verdict: JudgmentVerdict;
}

export type ProtocolValidation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issue: string };

const EXPLANATION_MAX_LENGTH = 8192;

export const JUDGMENT_SCHEMA: JSONSchema7 = {
  type: 'object',
  additionalProperties: false,
  required: ['protocolVersion', 'explanation', 'verdict'],
  properties: {
    protocolVersion: { type: 'string', enum: ['agent-judgment-2'] },
    explanation: { type: 'string', maxLength: EXPLANATION_MAX_LENGTH },
    verdict: { type: 'string', enum: [...JUDGMENT_VERDICTS] },
  },
};

export function validateJudgmentResponse(value: unknown): ProtocolValidation<JudgmentResponse> {
  const record = asClosedRecord(value, ['protocolVersion', 'verdict', 'explanation']);
  if (record === null) return fail('response is not an agent-judgment-2 object');
  if (record['protocolVersion'] !== 'agent-judgment-2') return fail('unknown protocolVersion');
  const verdict = record['verdict'];
  if (!isJudgmentVerdict(verdict)) return fail('verdict must be "holds", "fails", or "inconclusive"');
  const explanation = asBoundedString(record['explanation'], 0, EXPLANATION_MAX_LENGTH);
  if (explanation === null) return fail('explanation must be a bounded string');
  return {
    ok: true,
    value: { protocolVersion: 'agent-judgment-2', verdict, explanation },
  };
}

function isJudgmentVerdict(value: unknown): value is JudgmentVerdict {
  return JUDGMENT_VERDICTS.some((verdict) => verdict === value);
}

export const EXPLORE_PLAN = Symbol.for('e2e.explore.plan.v1');

export const EXTRACT_SCHEMA_NAME = 'agent-extract-2';

type ExtractResponse =
  | { readonly found: true; readonly value: unknown }
  | { readonly found: false; readonly missing: string | undefined };

const EXTRACT_VALUE_DEFINITION = 'extractValue';

export function extractSchema(shape: JSONSchema7): JSONSchema7 {
  const { definitions, $defs, ...value } = shape;
  const selfReferencing = refersToRoot(value) || Object.values({ ...definitions, ...$defs }).some(refersToRoot);
  const name = freeName(EXTRACT_VALUE_DEFINITION, new Set([...Object.keys(definitions ?? {}), ...Object.keys($defs ?? {})]));
  const target = `#/definitions/${name}`;
  const moved = <Schema>(schema: Schema): Schema => (selfReferencing ? retargetRootRefs(schema, target) : schema);
  const hoisted = {
    ...(definitions === undefined ? {} : moved(definitions)),
    ...(selfReferencing ? { [name]: moved(value) } : {}),
  };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['found', 'value', 'missing'],
    properties: {
      found: { type: 'boolean', description: 'false only when the observation cannot answer the instruction' },
      value: { anyOf: [selfReferencing ? { $ref: target } : value, { type: 'null' }], description: 'the extracted data; null when not found' },
      missing: { type: ['string', 'null'], description: 'when not found, what the observation lacks; null otherwise' },
    },
    ...(Object.keys(hoisted).length === 0 ? {} : { definitions: hoisted }),
    ...($defs === undefined ? {} : { $defs: moved($defs) }),
  };
}

function freeName(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let suffix = 2; taken.has(name); suffix += 1) name = `${base}${String(suffix)}`;
  return name;
}

function refersToRoot(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null) return false;
  if (Array.isArray(schema)) return schema.some(refersToRoot);
  return Object.entries(schema).some(([key, member]) =>
    key === '$ref' ? typeof member === 'string' && isRootRef(member) : refersToRoot(member));
}

function isRootRef(ref: string): boolean {
  return ref === '#' || (ref.startsWith('#/') && !ref.startsWith('#/definitions/') && !ref.startsWith('#/$defs/'));
}

function retargetRootRefs<Schema>(schema: Schema, target: string): Schema {
  if (typeof schema !== 'object' || schema === null) return schema;
  if (Array.isArray(schema)) return schema.map((member: unknown) => retargetRootRefs(member, target)) as Schema;
  return Object.fromEntries(Object.entries(schema).map(([key, member]: [string, unknown]) => [
    key,
    key === '$ref' && typeof member === 'string' && isRootRef(member) ? `${target}${member.slice(1)}` : retargetRootRefs(member, target),
  ])) as Schema;
}

export function validateExtractResponse(value: unknown): ProtocolValidation<ExtractResponse> {
  const record = asClosedRecord(value, ['found', 'value', 'missing']);
  if (record === null) return fail('response is not an agent-extract-2 object with found, value, and missing');
  if (record['found'] === true) return { ok: true, value: { found: true, value: record['value'] } };
  if (record['found'] !== false) return fail('found must be true or false');
  const missing = record['missing'];
  if (missing === null || missing === undefined) return { ok: true, value: { found: false, missing: undefined } };
  const bounded = asBoundedString(missing, 0, EXPLANATION_MAX_LENGTH);
  if (bounded === null) return fail('missing must be a bounded string or null');
  return { ok: true, value: { found: false, missing: bounded.trim() === '' ? undefined : bounded } };
}

export function planResponse(value: unknown): ProtocolValidation<ExtractResponse> {
  const legacy = validateExtractResponse(value);
  if (legacy.ok && legacy.value.found) return legacy;
  return { ok: true, value: { found: true, value } };
}

function fail(issue: string): { ok: false; issue: string } {
  return { ok: false, issue };
}

function asClosedRecord(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return null;
  }
  return value as Record<string, unknown>;
}

function asBoundedString(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') return null;
  const length = codePointLength(value);
  if (length < min || length > max) return null;
  return value;
}

function codePointLength(value: string): number {
  return [...value].length;
}
