import { types } from 'node:util';
import { isPlainObject } from '../internal/options.ts';
import { AgentError } from './error.ts';

interface ToolDefinition {
  readonly type: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
}

const SCHEMA_APPLICATORS: ReadonlySet<string> = new Set([
  'additionalItems', 'additionalProperties', 'allOf', 'anyOf', 'contains', 'contentSchema', 'else', 'if', 'items',
  'not', 'oneOf', 'prefixItems', 'propertyNames', 'then', 'unevaluatedItems', 'unevaluatedProperties',
]);

const SCHEMA_NAME_MAPS: ReadonlySet<string> = new Set(['$defs', 'definitions', 'dependencies', 'dependentSchemas', 'patternProperties', 'properties']);

const INDEX = /^(?:0|[1-9]\d*)$/;

const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set(['$comment', 'description', 'title']);

export function maskToolDescriptions<Definition extends ToolDefinition>(tools: readonly Definition[], redact: (text: string) => string): Definition[] {
  return tools.map((tool) => {
    const description = typeof tool.description === 'string' ? redact(tool.description) : tool.description;
    const inputSchema = maskSchemaDescriptions(tool.inputSchema, redact, `the input schema of tool ${JSON.stringify(tool.name ?? '')}`);
    if (description === tool.description && inputSchema === tool.inputSchema) return tool;
    return {
      ...tool,
      ...(description === tool.description ? {} : { description }),
      ...(inputSchema === tool.inputSchema ? {} : { inputSchema }),
    };
  });
}

export function maskSchemaDescriptions<Schema>(schema: Schema, redact: (text: string) => string, subject: string): Schema {
  try {
    return maskAnnotations(schema, redact, new WeakSet());
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    throw new AgentError(
      'POLICY_DENIED',
      `${subject} is nested too deep to mask the secret values in its descriptions, so it was not sent: flatten it, or move the nested part into $defs`,
      { cause },
    );
  }
}

function maskAnnotations<Node>(node: Node, redact: (text: string) => string, path: WeakSet<object>): Node {
  if (!holdsPlainData(node) || path.has(node)) return node;
  path.add(node);
  const masked = Array.isArray(node)
    ? rewritten(node, (_index, item) => maskAnnotations(item, redact, path))
    : rewritten(node, (key, value) => maskedValue(key, value, redact, path));
  path.delete(node);
  return masked;
}

function maskedValue(key: string, value: unknown, redact: (text: string) => string, path: WeakSet<object>): unknown {
  if (SCHEMA_ANNOTATIONS.has(key)) return typeof value === 'string' ? redact(value) : value;
  if (SCHEMA_APPLICATORS.has(key)) return maskAnnotations(value, redact, path);
  if (SCHEMA_NAME_MAPS.has(key) && holdsPlainData(value) && !Array.isArray(value)) {
    return rewritten(value, (_name, schema) => maskAnnotations(schema, redact, path));
  }
  return value;
}

function rewritten<Node extends object>(node: Node, change: (key: string, value: unknown) => unknown): Node {
  const descriptors: Record<string, PropertyDescriptor> = Object.getOwnPropertyDescriptors(node);
  const list = Array.isArray(node);
  const entries = list ? node.length : 0;
  let changed = false;
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (list ? !(INDEX.test(key) && Number(key) < entries) : descriptor.enumerable !== true) continue;
    const next = change(key, descriptor.value);
    if (Object.is(next, descriptor.value)) continue;
    descriptor.value = next;
    changed = true;
  }
  if (!changed) return node;
  const prototype = Object.getPrototypeOf(node) as object | null;
  return (list ? Object.defineProperties(Object.setPrototypeOf([], prototype), descriptors) : Object.create(prototype, descriptors)) as Node;
}

function holdsPlainData(node: unknown): node is Record<string, unknown> | unknown[] {
  if (typeof node !== 'object' || node === null || types.isProxy(node)) return false;
  const prototype = Object.getPrototypeOf(node) as object | null;
  const plain = Array.isArray(node) ? prototype === Array.prototype || isListPrototype(prototype) : isPlainObject(node) || isObjectPrototype(prototype);
  return plain && !hasGetter(node) && !writesItsOwnJson(node);
}

function isObjectPrototype(prototype: object | null): boolean {
  return prototype !== null && !types.isProxy(prototype) && Object.getPrototypeOf(prototype) === null && holdsNoCode(prototype, '__proto__');
}

function isListPrototype(prototype: object | null): boolean {
  if (prototype === null || types.isProxy(prototype) || !Array.isArray(prototype)) return false;
  return holdsNoCode(prototype) && isObjectPrototype(Object.getPrototypeOf(prototype) as object | null);
}

function holdsNoCode(prototype: object, accessor?: string): boolean {
  if (Object.getOwnPropertyDescriptor(prototype, 'toJSON') !== undefined) return false;
  return Reflect.ownKeys(prototype).every((key) => key === accessor || 'value' in Object.getOwnPropertyDescriptor(prototype, key)!);
}

function hasGetter(node: object): boolean {
  return Reflect.ownKeys(node).some((key) => !('value' in Object.getOwnPropertyDescriptor(node, key)!));
}

function writesItsOwnJson(node: object): boolean {
  return typeof Object.getOwnPropertyDescriptor(node, 'toJSON')?.value === 'function';
}
