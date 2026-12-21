import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsDeclarationDiff } from './detect.ts';

void test('needsDeclarationDiff runs on lockfile-only changes', () => {
  assert.equal(needsDeclarationDiff(['pnpm-lock.yaml']), true);
  assert.equal(needsDeclarationDiff(['docs/index.mdx']), false);
});
