/**
 * In-memory tabs or windows for the fake engine's `screens` capability: one
 * screen titled `Main` to start with, others as the test opens them the way
 * an app would, through `add`. Each has content of its own, which the fake
 * engine reads and acts on for the screen a call names (`resolve`).
 */

import type { EngineScreen, EngineScreens, OperationContext } from '@e2e-dev/core/lib/engine/index';
import { TestError } from './engine-runtime.ts';

/** `FIRST_SCREEN` of the contract, spelled out: the fake is the engine side, which the tests check against the constant. */
const FIRST = 'first';

export interface FakeScreens {
  /** The `screens` member the engine declares. */
  readonly hooks: EngineScreens;
  /** Opens a screen as the app would, a popup or a second window, and returns its id. */
  add(title: string): string;
  /** The open screens, in the order they opened. */
  list(): readonly EngineScreen[];
  /**
   * The open screen a call goes to: the one `screen` names (`FIRST_SCREEN`,
   * or an id), else the active one. `ACTION_FAILED` for one that has closed,
   * as the contract says, never another in its place.
   */
  resolve(screen: string | undefined): EngineScreen;
  /** Changes what the engine answers `screens.list` with from now on: another order, a screen left out, an id the contract refuses. */
  relist(answer: (open: readonly EngineScreen[]) => readonly EngineScreen[]): void;
}

export function createFakeScreens(options: {
  /** Whether the engine declares `screens.open`. */
  readonly opens: boolean;
  /** Told every call with the operation it arrived with. */
  readonly record: (method: string, operation: OperationContext) => void;
}): FakeScreens {
  let first = 'screen-1';
  const open: { readonly id: string; readonly title: string }[] = [{ id: first, title: 'Main' }];
  let active = first;
  let minted = 1;
  let answer = (listed: readonly EngineScreen[]): readonly EngineScreen[] => listed;

  const add = (title: string): string => {
    minted += 1;
    const id = `screen-${minted}`;
    // With none open, the one that opens is the first and the active one, as a browser's next tab is.
    if (open.length === 0) {
      first = id;
      active = id;
    }
    open.push({ id, title });
    return id;
  };
  const list = (): readonly EngineScreen[] => open.map((each) => ({ id: each.id, title: each.title, active: each.id === active, first: each.id === first }));
  const held = (id: string): { readonly id: string; readonly title: string } => {
    const found = open.find((each) => each.id === (id === FIRST ? first : id));
    if (found === undefined) throw new TestError('ACTION_FAILED', `no open screen has the id ${id}`);
    return found;
  };

  return {
    add,
    list,
    resolve: (screen) => {
      const id = held(screen ?? active).id;
      return list().find((each) => each.id === id)!;
    },
    relist: (next) => {
      answer = next;
    },
    hooks: {
      async list(operation) {
        options.record('screens.list', operation);
        return answer(list());
      },
      async activate(id, operation) {
        options.record(`screens.activate(${id})`, operation);
        active = held(id).id;
      },
      async close(id, operation) {
        options.record(`screens.close(${id})`, operation);
        const closing = held(id);
        open.splice(open.indexOf(closing), 1);
        if (active === closing.id) active = open.at(-1)?.id ?? '';
      },
      ...(options.opens
        ? {
            async open(operation: OperationContext) {
              options.record('screens.open', operation);
              const id = add('');
              return list().find((each) => each.id === id)!;
            },
          }
        : {}),
    },
  };
}
