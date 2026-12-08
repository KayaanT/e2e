import { describe, expect, it } from 'vitest';
import { collectModule, test } from '../../src/collect/registry.ts';

const noop = async () => {};

/** Registers one member of a serial group with `options`, whose own options are `group`. */
const member = (options: Parameters<typeof test>[1] & object, group: object = {}) =>
  collectModule(async () => {
    test.describe('flow', { serial: true, ...group }, () => {
      test('x', options as never, noop);
    });
  });

describe('the saved sessions of a serial group', () => {
  it('belong to the group: a member names neither the one it starts from nor the ones its contexts do', async () => {
    // A setup that fails skips the tests that need its session, and a group skips as one unit.
    await expect(member({ session: 'author' })).rejects.toThrow('test option "session" cannot be overridden inside a serial group; it belongs to the unit');
    await expect(member({ sessions: ['reviewer'] })).rejects.toThrow('test option "sessions" cannot be overridden inside a serial group; it belongs to the unit');
  });

  it('are set on the group itself', async () => {
    await expect(member({}, { session: 'author', sessions: ['reviewer'] })).resolves.toBeDefined();
  });
});
