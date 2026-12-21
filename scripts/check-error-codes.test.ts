import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sourceRoots } from './error-codes.ts';

void describe('sourceRoots', () => {
  void it('includes the integration packages whose codes the reference must document', () => {
    const roots = sourceRoots();
    assert.ok(roots.includes('packages/eas/src'), `expected packages/eas/src in ${roots.join(', ')}`);
    assert.ok(roots.includes('packages/smol/src'), `expected packages/smol/src in ${roots.join(', ')}`);
  });
});
