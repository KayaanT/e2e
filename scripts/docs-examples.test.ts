import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exampleFiles, unmappedExamples } from './docs-examples.ts';

void describe('exampleFiles', () => {
  void it('names the example files the docs and skill show, so the check has files to cover', () => {
    const files = exampleFiles();
    assert.ok(files.includes('docs/examples/web/browser-provider.ts'), files.join(', '));
    assert.ok(files.includes('docs/examples/skill/tasks.e2e.ts'), files.join(', '));
    assert.ok(files.includes('docs/examples/javascript/e2e.config.js'), files.join(', '));
  });
});

void describe('unmappedExamples', () => {
  void it('reports a new example the map was not updated for', () => {
    const map = exampleFiles().filter((file) => file !== 'docs/examples/web/browser-provider.ts');
    assert.deepEqual(unmappedExamples(map), ['docs/examples/web/browser-provider.ts']);
  });
});
