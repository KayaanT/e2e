import { describe, expect, it } from 'vitest';
import { readDocumentSemanticsFunction, readSemanticsFunction } from '../../src/index.ts';

describe('the reader as page source', () => {
  // An engine sends the function's text to the page: a build that left it something other than one expression would fail there.
  it('is one function expression', () => {
    const compiled: unknown = new Function(`return (${readSemanticsFunction.toString()});`)();
    expect(typeof compiled).toBe('function');
  });

  it('carries the reader inside the document walk', () => {
    expect(readDocumentSemanticsFunction.toString()).toContain(readSemanticsFunction.toString());
  });
});
