/** `context.desktop`'s window handles: one object per window within one `context.desktop`, each recording into its own steps. */

import type { EngineCall, EngineStepFactory, EngineStepOptions } from '@e2e-dev/core/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { createDesktop } from '../../src/desktop.ts';
import type { Answer, FakeDriver } from '../helpers/fake-driver.ts';
import { cleanUp, launched, operation } from '../helpers/surface.ts';

afterEach(cleanUp);

/** A step factory that notes each step it runs as `<label> <name>` in `into`. */
const recorded = (label: string, into: string[]): EngineStepFactory =>
  <Args extends unknown[], Result>(options: EngineStepOptions<Args>, run: (call: EngineCall, ...args: Args) => Promise<Result>) =>
    (...args: Args): Promise<Result> => {
      into.push(`${label} ${options.name}`);
      return run(operation(), ...args);
    };

const listing = (fake: FakeDriver): Answer => ({
  ok: true,
  data: [{ pid: fake.pid, id: 'w-mine', title: 'Sign In', is_focused: true }, { pid: fake.pid, id: 'w-panel', title: 'Controls' }],
});

describe('desktop windows across extends', () => {
  it('gives one window the same handle within one desktop member, and each member handles that record its own steps', async () => {
    const { surface } = await launched({ listWindows: [listing, listing, listing, listing, listing, listing] });
    const handle = { value: surface };
    const names: string[] = [];
    const first = createDesktop(handle, recorded('first', names)).desktop;
    const second = createDesktop(handle, recorded('second', names)).desktop;
    const a = await first.windows();
    expect((await first.windows())[0]).toBe(a[0]);
    const b = await second.windows();
    expect(b[0]).not.toBe(a[0]);
    names.length = 0;
    // A window the first member handed out records into the first member's steps, even once the second has it too.
    await b[1]!.isClosed();
    await a[1]!.isClosed();
    expect(names).toEqual(['second window.isClosed', 'first window.isClosed']);
  });
});
