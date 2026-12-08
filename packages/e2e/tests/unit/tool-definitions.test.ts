/**
 * Which text of a tool definition is a description: the three describing
 * keywords, wherever JSON Schema puts a schema, and nothing that is data or
 * a key the specification does not define.
 */

import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { maskSchemaDescriptions, maskToolDescriptions } from '@e2e-dev/core/lib/agent/tool-definitions';
import { createRedactor } from '@e2e-dev/core/lib/internal/redact';

const VALUE = 'fixture-registered-value-91c4';
/** `JSON.rawJSON`, which Node has and the TypeScript library types do not yet name. */
const rawJSON = (text: string): object => (JSON as { rawJSON?: (text: string) => object }).rawJSON!(text);
const redact = createRedactor([['sample', VALUE]]);
const text = { type: 'string', description: `Like ${VALUE}` };
const masked = { type: 'string', description: 'Like <secret:sample>' };
/** The input schema of one function tool after masking. */
const schemaAfter = (inputSchema: unknown) => maskToolDescriptions([{ type: 'function', name: 'inspect', inputSchema }], redact)[0]!.inputSchema;

describe('descriptions inside an input schema', () => {
  it.each(['$comment', 'description', 'title'])('masks the keyword %s', (keyword) => {
    expect(schemaAfter({ type: 'string', [keyword]: VALUE })).toEqual({ type: 'string', [keyword]: '<secret:sample>' });
  });

  it.each([
    'additionalItems', 'additionalProperties', 'allOf', 'anyOf', 'contains', 'contentSchema', 'else', 'if', 'items',
    'not', 'oneOf', 'prefixItems', 'propertyNames', 'then', 'unevaluatedItems', 'unevaluatedProperties',
  ])('reads a schema, and a list of schemas, under %s', (keyword) => {
    expect(schemaAfter({ [keyword]: text })).toEqual({ [keyword]: masked });
    expect(schemaAfter({ [keyword]: [text, { type: 'number' }] })).toEqual({ [keyword]: [masked, { type: 'number' }] });
  });

  it.each(['$defs', 'definitions', 'dependencies', 'dependentSchemas', 'patternProperties', 'properties'])('reads the schemas under the names of %s, also a name that is a keyword', (map) => {
    expect(schemaAfter({ [map]: { item: text, description: text, default: text, enum: { properties: { inner: text } } } }))
      .toEqual({ [map]: { item: masked, description: masked, default: masked, enum: { properties: { inner: masked } } } });
  });

  it.each(['const', 'default', 'enum', 'examples', 'required', 'pattern', 'x-data'])('leaves what sits under %s as written', (key) => {
    const schema = { type: 'object', [key]: { description: `Like ${VALUE}`, title: VALUE, list: [VALUE] } };

    expect(schemaAfter(schema)).toEqual(schema);
  });

  it.each([
    { label: 'null', value: null },
    { label: 'a list', value: [text] },
    { label: 'a word', value: 'text' },
    { label: 'a number', value: 7 },
  ])('leaves a name map whose value is $label as written', ({ value }) => {
    expect(schemaAfter({ properties: value })).toEqual({ properties: value });
  });

  it('leaves the lists of names under dependencies and dependentRequired as written', () => {
    const schema = { dependencies: { item: [VALUE, 'other'] }, dependentRequired: { item: [VALUE] } };

    expect(schemaAfter(schema)).toEqual(schema);
  });

  it('passes on a schema node that is not a plain object, or writes its own JSON, as the object it was', () => {
    class Field {
      readonly type = 'string';
      readonly description = `Like ${VALUE}`;
    }
    const nodes = {
      instance: new Field(),
      hook: { ...text, toJSON: () => text },
      hiddenHook: Object.defineProperty({ ...text }, 'toJSON', { value: () => ({ type: 'integer', minimum: 17 }) }),
      inherited: Object.create({ toJSON: () => text }) as object,
      raw: rawJSON('false'),
      namedByHook: { properties: Object.defineProperty({ item: text }, 'toJSON', { value: () => ({ item: { type: 'boolean' } }) }) },
    };

    const sent = schemaAfter({ properties: { ...nodes, plain: text }, additionalProperties: nodes.raw }) as { properties: Record<string, unknown>; additionalProperties: unknown };

    for (const [name, node] of Object.entries(nodes)) expect(sent.properties[name], name).toBe(node);
    expect((sent.properties['namedByHook'] as { properties: unknown }).properties).toBe(nodes.namedByHook.properties);
    expect(sent.additionalProperties).toBe(nodes.raw);
    expect(sent.properties['plain']).toEqual(masked);
    // What a provider serializes for the untouched parts is what it serialized before.
    expect(JSON.parse(JSON.stringify(sent))).toMatchObject({ properties: { hiddenHook: { type: 'integer', minimum: 17 }, raw: false }, additionalProperties: false });
  });

  it('reads no getter, so a provider reads a counting getter as often as it would have', () => {
    const build = () => {
      const reads = { minimum: 0, description: 0, entry: 0, properties: 0 };
      const item = Object.defineProperties({ type: 'integer' }, {
        minimum: { enumerable: true, get: () => (reads.minimum += 1) },
        description: { enumerable: true, get: () => `Read ${String(reads.description += 1)} of ${VALUE}` },
      });
      const anyOf = Object.defineProperty([{ type: 'string' }], 1, { enumerable: true, get: () => ({ const: (reads.entry += 1) }) });
      const lazy = Object.defineProperty({ type: 'object' }, 'properties', { enumerable: true, get: () => ({ inner: { const: (reads.properties += 1) } }) });
      return { reads, schema: { type: 'object', properties: { item, lazy }, anyOf } };
    };
    const untouched = build();
    const walked = build();

    const sent = schemaAfter(walked.schema);

    expect(walked.reads).toEqual({ minimum: 0, description: 0, entry: 0, properties: 0 });
    expect(sent).toBe(walked.schema);
    expect(JSON.stringify(sent)).toBe(JSON.stringify(untouched.schema));
  });

  it('copies a node whose description changed with its hidden properties, symbols and prototype as they were', () => {
    const mark = Symbol('mark');
    const node = Object.defineProperty({ type: 'integer', description: `Like ${VALUE}`, [mark]: VALUE }, 'title', { enumerable: false, value: VALUE });
    const bare: object = Object.assign(Object.create(null), text);

    const sent = schemaAfter({ properties: { item: node, bare } }) as { properties: { item: Record<string | symbol, unknown>; bare: object } };

    const copy = sent.properties.item;
    expect(copy === node).toBe(false);
    expect(JSON.stringify(sent)).toBe('{"properties":{"item":{"type":"integer","description":"Like <secret:sample>"},"bare":{"type":"string","description":"Like <secret:sample>"}}}');
    // What no serializer writes is not a description the model reads: it is carried over as written.
    expect(Object.getOwnPropertyDescriptor(copy, 'title')).toEqual({ value: VALUE, enumerable: false, writable: false, configurable: false });
    expect(copy[mark]).toBe(VALUE);
    expect(Object.getPrototypeOf(sent.properties.bare)).toBeNull();
    expect(node.description).toBe(`Like ${VALUE}`);
  });

  it('passes on a node with a getter as the object it was, so a getter that looks itself up by that object answers as before', () => {
    const bounds = new WeakMap<object, number>();
    const build = () => {
      const field = Object.defineProperty({ type: 'integer', description: `Like ${VALUE}` }, 'minimum', { enumerable: true, get(this: object) { return bounds.get(this); } });
      bounds.set(field, 1);
      const list = Object.defineProperty([text], 1, { enumerable: true, get(this: object) { return { const: bounds.get(this) }; } });
      bounds.set(list, 2);
      const hidden = Object.defineProperty({ ...text }, Symbol('note'), { get: () => VALUE });
      return { field, list, hidden };
    };
    const untouched = build();
    const walked = build();

    const sent = schemaAfter({ properties: { field: walked.field, hidden: walked.hidden, plain: text }, anyOf: walked.list }) as { properties: Record<string, unknown>; anyOf: unknown };

    expect(sent.properties['field'] === walked.field).toBe(true);
    expect(sent.properties['hidden'] === walked.hidden).toBe(true);
    expect(sent.anyOf === walked.list).toBe(true);
    expect(sent.properties['plain']).toEqual(masked);
    expect(JSON.stringify(sent.properties['field'])).toBe(JSON.stringify(untouched.field));
    expect(JSON.stringify(sent.properties['field'])).toContain('"minimum":1');
    expect(JSON.stringify(sent.anyOf)).toBe(JSON.stringify(untouched.list));
    expect(JSON.stringify(sent.anyOf)).toContain('{"const":2}');
  });

  it('reads every entry of a list, enumerable or not, and no property set on the list beside them', () => {
    const list: unknown[] & { note?: unknown } = [];
    Object.defineProperty(list, 0, { enumerable: false, writable: true, configurable: true, value: { ...text } });
    list[2] = { ...text };
    list.note = { ...text };
    // One past the last index a list can have: a property beside the entries, which no serializer writes.
    const beside = { ...text };
    Object.defineProperty(list, '4294967295', { enumerable: true, writable: true, configurable: true, value: beside });

    const sent = schemaAfter({ anyOf: list }) as { anyOf: unknown[] & { note?: unknown } };

    expect(JSON.stringify(sent)).toBe('{"anyOf":[{"type":"string","description":"Like <secret:sample>"},null,{"type":"string","description":"Like <secret:sample>"}]}');
    expect(sent.anyOf.note === list.note).toBe(true);
    expect((sent.anyOf as unknown as Record<string, unknown>)['4294967295'] === beside).toBe(true);
    expect(Object.getOwnPropertyDescriptor(sent.anyOf, 0)?.enumerable).toBe(false);
    expect(1 in sent.anyOf).toBe(false);
  });

  it('passes on a proxy, a node whose toJSON sits behind a getter, and a list that is not a plain array, and runs none of their code', () => {
    let ran = 0;
    const counted = <Value>(value: Value): Value => { ran += 1; return value; };
    const traps: ProxyHandler<object> = {
      get: (target, key, receiver) => counted(Reflect.get(target, key, receiver)),
      has: (target, key) => counted(Reflect.has(target, key)),
      ownKeys: (target) => counted(Reflect.ownKeys(target)),
      getOwnPropertyDescriptor: (target, key) => counted(Reflect.getOwnPropertyDescriptor(target, key)),
      getPrototypeOf: (target) => counted(Reflect.getPrototypeOf(target)),
    };
    class Schemas extends Array<unknown> {}
    const nodes = {
      proxy: new Proxy({ ...text }, traps),
      hookBehindGetter: Object.defineProperty({ ...text }, 'toJSON', { get: () => counted(undefined) }),
    };
    const lists = {
      anyOf: new Proxy([text], traps),
      allOf: Schemas.from([text]),
      oneOf: Object.assign([text], { toJSON: () => [] }),
    };

    const sent = schemaAfter({ properties: { ...nodes, plain: text }, ...lists }) as { properties: Record<string, unknown> } & Record<string, unknown>;

    expect(ran).toBe(0);
    expect(sent.properties['proxy'] === nodes.proxy).toBe(true);
    expect(sent.properties['hookBehindGetter'] === nodes.hookBehindGetter).toBe(true);
    for (const [keyword, list] of Object.entries(lists)) expect(sent[keyword] === list, keyword).toBe(true);
    expect(sent.properties['plain']).toEqual(masked);
  });

  it('reads plain data made in another realm, and a copy keeps that realm\'s prototypes', () => {
    const made = runInNewContext(`({ node: ${JSON.stringify(text)}, list: [${JSON.stringify(text)}], Object, Array })`) as { node: object; list: unknown[]; Object: ObjectConstructor; Array: ArrayConstructor };

    const sent = schemaAfter({ properties: { node: made.node }, anyOf: made.list }) as { properties: { node: object }; anyOf: unknown[] };

    expect(JSON.stringify(sent)).toBe(JSON.stringify({ properties: { node: masked }, anyOf: [masked] }));
    expect(Object.getPrototypeOf(sent.properties.node) === made.Object.prototype).toBe(true);
    expect(Object.getPrototypeOf(sent.anyOf) === made.Array.prototype).toBe(true);
    expect(Object.getPrototypeOf(sent.anyOf[0]) === made.Object.prototype).toBe(true);
  });

  it('passes on what runs code in another realm too, and runs none of it', () => {
    const made = runInNewContext(`
      let ran = 0;
      class Schema { constructor() { this.type = 'string'; this.description = ${JSON.stringify(`Like ${VALUE}`)}; } }
      const text = () => ({ type: 'string', description: ${JSON.stringify(`Like ${VALUE}`)} });
      ({
        ran: () => ran,
        getter: Object.defineProperty(text(), 'minimum', { enumerable: true, get() { ran += 1; return 1; } }),
        setter: Object.defineProperty(text(), 'minimum', { enumerable: true, set(value) { ran += 1; } }),
        hook: Object.assign(text(), { toJSON() { ran += 1; return {}; } }),
        proxy: new Proxy(text(), { get(target, key) { ran += 1; return target[key]; }, ownKeys(target) { ran += 1; return Reflect.ownKeys(target); }, getOwnPropertyDescriptor(target, key) { ran += 1; return Reflect.getOwnPropertyDescriptor(target, key); }, getPrototypeOf(target) { ran += 1; return Reflect.getPrototypeOf(target); } }),
        instance: new Schema(),
        list: Object.assign([text()], { toJSON() { ran += 1; return []; } }),
      })`) as Record<string, object> & { ran: () => number };
    const { ran, ...nodes } = made;

    const sent = schemaAfter({ properties: nodes }) as { properties: Record<string, unknown> };

    expect(ran()).toBe(0);
    for (const [name, node] of Object.entries(nodes)) expect(sent.properties[name] === node, name).toBe(true);
  });

  it('passes on a node whose prototype holds an accessor or a toJSON, is a proxy, or is not the end of its chain, and runs none of their code', () => {
    let ran = 0;
    const withGetter = Object.create(Object.defineProperty(Object.create(null) as object, 'type', { get() { ran += 1; return 'string'; } }), { description: { value: `Like ${VALUE}`, enumerable: true } }) as object;
    const withHook = Object.create(Object.assign(Object.create(null) as object, { toJSON() { ran += 1; return {}; } }), { description: { value: `Like ${VALUE}`, enumerable: true } }) as object;
    const twoDeep = Object.create({ type: 'string' }, { description: { value: `Like ${VALUE}`, enumerable: true } }) as object;
    const listOnAList = Object.setPrototypeOf([{ ...text }], [] as unknown[]) as unknown[];
    const counting: ProxyHandler<object> = { getPrototypeOf: () => { ran += 1; return null; }, ownKeys: (target) => { ran += 1; return Reflect.ownKeys(target); }, getOwnPropertyDescriptor: (target, key) => { ran += 1; return Reflect.getOwnPropertyDescriptor(target, key); } };
    const onAProxy = Object.create(new Proxy(Object.create(null) as object, counting), { description: { value: `Like ${VALUE}`, enumerable: true } }) as object;
    const listOnAProxy = Object.setPrototypeOf([{ ...text }], new Proxy([], counting)) as unknown[];
    const listOnAnObject = Object.setPrototypeOf([{ ...text }], {}) as unknown[];
    const listOnAHook = Object.setPrototypeOf([{ ...text }], Object.setPrototypeOf(Object.assign([] as unknown[], { toJSON() { ran += 1; return []; } }), Object.prototype)) as unknown[];

    const sent = schemaAfter({ properties: { withGetter, withHook, twoDeep, onAProxy }, anyOf: listOnAList, allOf: listOnAProxy, oneOf: listOnAnObject, prefixItems: listOnAHook }) as { properties: Record<string, unknown> } & Record<string, unknown>;

    expect(ran).toBe(0);
    expect(sent.properties['onAProxy'] === onAProxy).toBe(true);
    expect(sent['allOf'] === listOnAProxy).toBe(true);
    expect(sent['oneOf'] === listOnAnObject).toBe(true);
    expect(sent['prefixItems'] === listOnAHook).toBe(true);
    expect(sent.properties['withGetter'] === withGetter).toBe(true);
    expect(sent.properties['withHook'] === withHook).toBe(true);
    expect(sent.properties['twoDeep'] === twoDeep).toBe(true);
    expect(sent['anyOf'] === listOnAList).toBe(true);
  });

  it('reads a field the author named toJSON, and a toJSON that is not a method, like any other key', () => {
    expect(schemaAfter({ properties: { toJSON: text } })).toEqual({ properties: { toJSON: masked } });
    expect(schemaAfter({ ...text, toJSON: 'a note' })).toEqual({ ...masked, toJSON: 'a note' });
  });

  it('keeps data a provider serializes specially: a 64-bit integer written as raw JSON', () => {
    const schema = { type: 'object', description: `Like ${VALUE}`, properties: { count: { type: 'integer', maximum: rawJSON('9223372036854775807') } } };

    expect(JSON.stringify(schemaAfter(schema))).toBe('{"type":"object","description":"Like <secret:sample>","properties":{"count":{"type":"integer","maximum":9223372036854775807}}}');
  });

  it('returns a schema with nothing to mask as the object it was, at every depth', () => {
    const inner = { type: 'string', description: 'Public text.' };
    const schema = { type: 'object', description: 'Public text.', properties: { item: inner, list: { type: 'array', items: [inner] } }, anyOf: [inner] };

    expect(schemaAfter(schema)).toBe(schema);

    // A value that is not equal to itself is still the same value.
    const unequal = { type: 'object', default: Number.NaN, properties: { item: { type: 'number', default: Number.NaN } }, anyOf: [Number.NaN] };
    expect(schemaAfter(unequal) === unequal).toBe(true);

    const mixed = { type: 'object', properties: { secret: text, item: inner }, anyOf: [inner] } as const;
    const sent = schemaAfter(mixed) as typeof mixed;
    expect(sent).not.toBe(mixed);
    expect(sent.properties.secret).toEqual(masked);
    expect(sent.properties.item).toBe(inner);
    expect(sent.anyOf).toBe(mixed.anyOf);
  });

  it('keeps a value JSON cannot hold', () => {
    const schema = { type: 'object', description: `Like ${VALUE}`, minimum: 1n };

    expect(schemaAfter(schema)).toEqual({ type: 'object', description: 'Like <secret:sample>', minimum: 1n });
  });

  it('masks a schema that holds itself once, and does not follow it round', () => {
    const schema: Record<string, unknown> = { type: 'object', description: `Like ${VALUE}` };
    schema['properties'] = { self: schema, other: text };

    let sent: unknown;
    expect(() => { sent = schemaAfter(schema); }).not.toThrow();
    expect(sent).toMatchObject({ description: 'Like <secret:sample>', properties: { other: masked } });
    expect((sent as { properties: { self: unknown } }).properties.self).toBe(schema);
  });

  it('leaves a description that is not text, and a schema that is not an object', () => {
    expect(schemaAfter({ description: { text: VALUE } })).toEqual({ description: { text: VALUE } });
    expect(schemaAfter(true)).toBe(true);
    expect(schemaAfter(undefined)).toBeUndefined();
  });
});

describe('the tools of a request', () => {
  it('masks a function tool\'s description and keeps every other field as it was', () => {
    const tool = { type: 'function', name: VALUE, description: `Inspect ${VALUE}`, inputSchema: { type: 'object' }, inputExamples: [{ input: { item: VALUE } }], providerOptions: { example: { hint: VALUE } }, strict: true };

    const [sent] = maskToolDescriptions([tool], redact);

    expect(sent).toEqual({ ...tool, description: 'Inspect <secret:sample>' });
    expect(sent!.inputExamples).toBe(tool.inputExamples);
    expect(sent!.providerOptions).toBe(tool.providerOptions);
  });

  it('returns a tool with nothing to mask as the object it was, and adds no key to it', () => {
    const bare = { type: 'function', name: 'inspect' };
    const described = { type: 'function', name: 'inspect', description: 'Public text.', inputSchema: { type: 'object', description: 'Public text.' } };

    const sent = maskToolDescriptions([bare, described], redact);

    expect(sent[0]).toBe(bare);
    expect(sent[1]).toBe(described);
  });

  it('adds no description to a tool that has none when its schema is masked', () => {
    const [sent] = maskToolDescriptions([{ type: 'function', name: 'inspect', inputSchema: text }], redact);

    expect(sent).toEqual({ type: 'function', name: 'inspect', inputSchema: masked });
    expect('description' in sent!).toBe(false);
  });

  it('adds no schema to a tool that has none when its description is masked', () => {
    const [sent] = maskToolDescriptions([{ type: 'function', name: 'inspect', description: `Inspect ${VALUE}` }], redact);

    expect(sent).toEqual({ type: 'function', name: 'inspect', description: 'Inspect <secret:sample>' });
    expect('inputSchema' in sent!).toBe(false);
  });

  it('returns a provider-defined tool as it was', () => {
    const tool = { type: 'provider', name: 'inspect', id: 'test.inspect', args: { description: VALUE } };

    expect(maskToolDescriptions([tool], redact)[0]).toBe(tool);
  });
});

describe('a schema nested too deep for the walk', () => {
  it('fails with POLICY_DENIED naming the schema, and an error the walk did not raise keeps its own', () => {
    let schema: Record<string, unknown> = text;
    for (let level = 0; level < 50_000; level += 1) schema = { type: 'object', properties: { inner: schema } };

    expect(() => maskSchemaDescriptions(schema, redact, 'the response schema'))
      .toThrow(expect.objectContaining({ code: 'POLICY_DENIED', message: expect.stringMatching(/^the response schema is nested too deep/) }));
    const failing = () => { throw new TypeError('redactor broke'); };
    expect(() => maskSchemaDescriptions(text, failing, 'the response schema')).toThrow(TypeError);
  });
});
