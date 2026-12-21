import { describe, expect, it } from 'vitest';
import { nodeOp } from '../../src/in-page/node-ops.ts';

class FakeElement extends EventTarget {
  constructor(readonly isConnected: boolean) {
    super();
  }
}

class FakeInput extends FakeElement {
  readonly type = 'file';
  files: readonly File[] | null = null;
  value = '';
}

class FakeDataTransfer {
  readonly files: File[] = [];
  readonly items = { add: (file: File) => this.files.push(file) };
}

const NOTE = [{ name: 'note.txt', mimeType: 'text/plain', base64: btoa('note') }];

const run: (node: FakeInput, name: 'setFiles' | 'clearFiles', args: readonly unknown[]) => void = new Function('Element', 'HTMLInputElement', 'DataTransfer', `return (${nodeOp.toString()})`)(FakeElement, FakeInput, FakeDataTransfer);

describe('setFiles', () => {
  it('refuses a named input when it is no longer in the document, gives it no files, and fires no change event', () => {
    const input = new FakeInput(false);
    const fired: string[] = [];
    input.addEventListener('change', (event) => fired.push(event.type));

    expect(() => run(input, 'setFiles', [NOTE, true])).toThrow('Node is detached: it is no longer in the document');
    expect(input.files).toBeNull();
    expect(fired).toEqual([]);
  });
});

describe('clearFiles', () => {
  it('refuses a named input when it is no longer in the document, keeps its files, and fires no change event', () => {
    const input = new FakeInput(false);
    const files = [new File(['note'], 'note.txt')];
    input.files = files;
    const fired: string[] = [];
    input.addEventListener('change', (event) => fired.push(event.type));

    expect(() => run(input, 'clearFiles', [true])).toThrow('Node is detached: it is no longer in the document');
    expect(input.files).toBe(files);
    expect(fired).toEqual([]);
  });
});
