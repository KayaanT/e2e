/**
 * The descriptions in the tool definitions of a model request, with
 * registered secret values masked like the rest of the model's input.
 *
 * Only text the model reads and never repeats is rewritten: a tool's
 * description, and each `description`, `title` and `$comment` inside its
 * input schema. A tool's name, its schema's field names and values, its
 * input examples, and its provider options are its contract, and go out as
 * written: masking them would change how the tool is called. Nothing here
 * refuses a tool.
 *
 * Only plain data is read and copied: a plain object or array, of this realm
 * or another, whose properties are all values. A part that runs a schema's own
 * code when it is read or serialized (a property behind a getter or setter, a
 * `toJSON` method, a proxy, an instance of a class that does not extend null)
 * is passed on as the object it was, with whatever is inside it. So the walk
 * runs none of a schema's code, and none of it ever runs on a copy. A node is
 * copied only where a description in it changed; a definition with nothing to
 * mask is returned as the object it was. A provider-defined tool has neither
 * field and comes back as it was.
 *
 * The same walk masks the response schema of a judgment (`agent.extract`'s
 * caller schema), which the model reads the same way.
 *
 * That holds for JSON data on the built-in prototypes as the runtime ships
 * them, down to the depth the walk's recursion reaches: a schema nested
 * deeper than that fails the step with `POLICY_DENIED`, naming the schema,
 * before any request, and nothing of it goes out unmasked.
 */

import { types } from 'node:util';
import { isPlainObject } from '../internal/options.ts';
import { AgentError } from './error.ts';

/** One tool of a model request, in the provider specification's JSON shape. */
interface ToolDefinition {
  readonly type: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
}

/** The JSON Schema keywords whose value is one schema or a list of schemas. */
const SCHEMA_APPLICATORS: ReadonlySet<string> = new Set([
  'additionalItems', 'additionalProperties', 'allOf', 'anyOf', 'contains', 'contentSchema', 'else', 'if', 'items',
  'not', 'oneOf', 'prefixItems', 'propertyNames', 'then', 'unevaluatedItems', 'unevaluatedProperties',
]);

/**
 * The JSON Schema keywords whose value maps the author's names to schemas.
 * Draft 7's `dependencies` maps a name to a schema or to a list of names,
 * and a list of names has nothing to mask.
 */
const SCHEMA_NAME_MAPS: ReadonlySet<string> = new Set(['$defs', 'definitions', 'dependencies', 'dependentSchemas', 'patternProperties', 'properties']);

/** A key written as a whole number, which names an entry of a list when it is below the list's length. */
const INDEX = /^(?:0|[1-9]\d*)$/;

/** The JSON Schema keywords that only describe: the model reads them and never repeats them. */
const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set(['$comment', 'description', 'title']);

/**
 * The request's tools with each tool's description, and its schema's
 * descriptions, masked. A tool with nothing to mask is the same object as
 * before.
 */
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

/**
 * `schema` with its `description`, `title` and `$comment` masked wherever it
 * holds a schema; the same object when nothing changed. A schema nested too
 * deep for the walk fails with `POLICY_DENIED` naming `subject`, since what
 * it holds cannot be shown to be masked.
 */
export function maskSchemaDescriptions<Schema>(schema: Schema, redact: (text: string) => string, subject: string): Schema {
  try {
    return maskAnnotations(schema, redact, new WeakSet());
  } catch (cause) {
    // A stack overflow is the one RangeError the walk raises; anything else is not ours to rename.
    if (!(cause instanceof RangeError)) throw cause;
    throw new AgentError(
      'POLICY_DENIED',
      `${subject} is nested too deep to mask the secret values in its descriptions, so it was not sent: flatten it, or move the nested part into $defs`,
      { cause },
    );
  }
}

/**
 * A schema with its describing keywords masked, wherever the specification
 * puts a schema. Data (a default, an allowed value), and keys the
 * specification does not define, are left as written: what sits there is
 * not a description, whatever it is called. A node met again on its own
 * path, in a schema that holds itself, is returned as it was.
 */
function maskAnnotations<Node>(node: Node, redact: (text: string) => string, path: WeakSet<object>): Node {
  if (!holdsPlainData(node) || path.has(node)) return node;
  path.add(node);
  const masked = Array.isArray(node)
    ? rewritten(node, (_index, item) => maskAnnotations(item, redact, path))
    : rewritten(node, (key, value) => maskedValue(key, value, redact, path));
  path.delete(node);
  return masked;
}

/** What one keyword of a schema holds after masking; the same value when nothing in it changed. */
function maskedValue(key: string, value: unknown, redact: (text: string) => string, path: WeakSet<object>): unknown {
  if (SCHEMA_ANNOTATIONS.has(key)) return typeof value === 'string' ? redact(value) : value;
  if (SCHEMA_APPLICATORS.has(key)) return maskAnnotations(value, redact, path);
  if (SCHEMA_NAME_MAPS.has(key) && holdsPlainData(value) && !Array.isArray(value)) {
    return rewritten(value, (_name, schema) => maskAnnotations(schema, redact, path));
  }
  return value;
}

/**
 * `node` with each value `JSON.stringify` writes replaced by `change`: every
 * index of a list, and the enumerable keys of an object. The same node when
 * no value changed; a copy keeps the properties no serializer writes, and
 * the prototype.
 */
function rewritten<Node extends object>(node: Node, change: (key: string, value: unknown) => unknown): Node {
  const descriptors: Record<string, PropertyDescriptor> = Object.getOwnPropertyDescriptors(node);
  const list = Array.isArray(node);
  // A list's entries are the keys below its length: a key past the last index a list can have is a property beside them.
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

/**
 * Whether the walk may read and copy `node`: a plain object or a plain
 * array, of this realm or another, that holds only values. Anything else
 * runs the author's code when it is read or serialized, and is found out
 * without running any.
 */
function holdsPlainData(node: unknown): node is Record<string, unknown> | unknown[] {
  if (typeof node !== 'object' || node === null || types.isProxy(node)) return false;
  const prototype = Object.getPrototypeOf(node) as object | null;
  const plain = Array.isArray(node) ? prototype === Array.prototype || isListPrototype(prototype) : isPlainObject(node) || isObjectPrototype(prototype);
  return plain && !hasGetter(node) && !writesItsOwnJson(node);
}

/**
 * Whether `prototype` can be the `Object.prototype` of another realm, such
 * as a `node:vm` context: the end of its chain, with nothing a serializer
 * or a property read would run. Its `__proto__` is the one accessor such a
 * prototype has.
 */
function isObjectPrototype(prototype: object | null): boolean {
  return prototype !== null && !types.isProxy(prototype) && Object.getPrototypeOf(prototype) === null && holdsNoCode(prototype, '__proto__');
}

/** Whether `prototype` can be the `Array.prototype` of another realm: a list on such an `Object.prototype`. */
function isListPrototype(prototype: object | null): boolean {
  if (prototype === null || types.isProxy(prototype) || !Array.isArray(prototype)) return false;
  return holdsNoCode(prototype) && isObjectPrototype(Object.getPrototypeOf(prototype) as object | null);
}

/** Whether a prototype that is no proxy has no `toJSON` and no accessor, but for the one named. */
function holdsNoCode(prototype: object, accessor?: string): boolean {
  if (Object.getOwnPropertyDescriptor(prototype, 'toJSON') !== undefined) return false;
  return Reflect.ownKeys(prototype).every((key) => key === accessor || 'value' in Object.getOwnPropertyDescriptor(prototype, key)!);
}

/** Whether any property of the node, of any kind, sits behind a getter or a setter. */
function hasGetter(node: object): boolean {
  return Reflect.ownKeys(node).some((key) => !('value' in Object.getOwnPropertyDescriptor(node, key)!));
}

/**
 * Whether `JSON.stringify` asks the node for its own JSON: a `toJSON` method
 * of its own. One behind a getter never gets here: `hasGetter` is asked
 * first.
 */
function writesItsOwnJson(node: object): boolean {
  return typeof Object.getOwnPropertyDescriptor(node, 'toJSON')?.value === 'function';
}
