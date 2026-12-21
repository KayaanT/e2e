import { expect, it } from 'vitest';
import { jsonData, redactedContent } from '../src/ai-trace-content.ts';

it('replaces binary values before or after toJSON and preserves bigint values', () => {
  expect(jsonData({
    bytes: new Uint8Array(3),
    nested: [new ArrayBuffer(8)],
    view: new DataView(new ArrayBuffer(4)),
    n: 1n,
    buffer: Buffer.from('abc'),
    wrapped: { toJSON: () => new Uint8Array([65, 66]) },
  })).toEqual({
    bytes: '[binary 3 bytes omitted]',
    nested: ['[binary 8 bytes omitted]'],
    view: '[binary 4 bytes omitted]',
    n: '1',
    buffer: '[binary 3 bytes omitted]',
    wrapped: '[binary 2 bytes omitted]',
  });
  expect(jsonData(Buffer.from('abc'))).toBe('[binary 3 bytes omitted]');
});

it('leaves plain text and JSON of other attributes as they are, but for redaction', () => {
  const redact = (text: string): string => text.replaceAll('hunter2', '<secret>');
  expect(redactedContent('gen_ai.request.model', 'gpt hunter2', redact)).toBeUndefined();
  expect(redactedContent('gen_ai.tool.call.result', '{"type":"blob","content":"aGVsbG8=","pw":"hunter2"}', redact))
    .toBe('{"type":"blob","content":"aGVsbG8=","pw":"<secret>"}');
  for (const text of ['{broken', '['.repeat(6000) + '0' + ']'.repeat(6000)]) {
    expect(redactedContent('gen_ai.input.messages', text, redact)).toBe('"[content omitted]"');
    expect(redactedContent('exception.message', text, redact)).toBeUndefined();
  }
  expect(redactedContent('ai.response.usage', '{"hu\\u006eter2":42}', redact)).toBe('{"<secret>":42}');
  expect(redactedContent('toString', '{broken', redact)).toBeUndefined();
});

it('keeps an object that only looks like a serialized Buffer', () => {
  expect(jsonData({ v: { type: 'Buffer', data: ['a'] } })).toEqual({ v: { type: 'Buffer', data: ['a'] } });
  expect(jsonData({ v: { type: 'Buffer', data: [1], extra: true } })).toEqual({ v: { type: 'Buffer', data: [1], extra: true } });
  expect(jsonData({ v: { type: 'Buffer', data: Object.assign([65], { length: 3 }) } })).toEqual({ v: { type: 'Buffer', data: [65, null, null] } });
  class Upload {
    constructor(readonly filename: string, readonly data: number[]) {}
    get type(): string { return 'Buffer'; }
  }
  expect(jsonData({ v: new Upload('report.csv', [97, 98, 99]) })).toEqual({ v: { filename: 'report.csv', data: [97, 98, 99] } });
  class Shaped {
    readonly type = 'Buffer';
    readonly data = [1, 2];
  }
  expect(jsonData({ v: new Shaped() })).toEqual({ v: { type: 'Buffer', data: [1, 2] } });
  const hidden = Object.defineProperty({ note: 'keep me', data: [1, 2] }, 'type', { value: 'Buffer', enumerable: false });
  expect(jsonData({ v: hidden })).toEqual({ v: { note: 'keep me', data: [1, 2] } });
});

it('reads each value once, as JSON.stringify does without a replacer', () => {
  let reads = 0;
  const list: number[] = [];
  Object.defineProperty(list, 0, { enumerable: true, get: () => { reads += 1; if (reads > 1) throw new Error('read twice'); return 1; } });
  list.length = 1;
  expect(jsonData(list)).toEqual([1]);
  let dataReads = 0;
  const record = { type: 'text', get data() { dataReads += 1; if (dataReads > 1) throw new Error('read twice'); return 'x'; } };
  expect(jsonData({ record })).toEqual({ record: { type: 'text', data: 'x' } });
  let byteReads = 0;
  const bytes: number[] = [];
  Object.defineProperty(bytes, 0, { enumerable: true, get: () => { byteReads += 1; if (byteReads > 1) throw new Error('read twice'); return 65; } });
  expect(jsonData({ type: 'Buffer', data: bytes })).toEqual({ type: 'Buffer', data: [65] });
});
