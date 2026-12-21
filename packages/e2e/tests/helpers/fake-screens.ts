import type { EngineCall, EngineScreen, EngineScreens } from '@e2e-dev/core/lib/engine/index';
import { TestError } from './engine-runtime.ts';

const FIRST = 'first';

type FakeScreen = EngineScreen & { readonly focused: boolean; readonly first: boolean };

export interface FakeScreens {
  hooksFor(handle: ScreensHandle): EngineScreens;
  add(title: string): string;
  list(): readonly FakeScreen[];
  resolve(screen: string | undefined): FakeScreen;
  relist(answer: (open: readonly FakeScreen[]) => readonly FakeScreen[]): void;
}

interface ScreensHandle {
  readonly index: number;
}

export function createFakeScreens(options: {
  readonly opens: boolean;
  readonly record: (method: string, handle: ScreensHandle, call: EngineCall) => void;
}): FakeScreens {
  let first = 'screen-1';
  const open: { readonly id: string; readonly title: string }[] = [{ id: first, title: 'Main' }];
  let active = first;
  let minted = 1;
  let answer = (listed: readonly FakeScreen[]): readonly FakeScreen[] => listed;

  const add = (title: string): string => {
    minted += 1;
    const id = `screen-${minted}`;
    if (open.length === 0) {
      first = id;
      active = id;
    }
    open.push({ id, title });
    return id;
  };
  const list = (): readonly FakeScreen[] => open.map((each) => ({ id: each.id, title: each.title, focused: each.id === active, first: each.id === first }));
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
    hooksFor: (handle) => ({
      async list(call) {
        options.record('screens.list', handle, call);
        const listed = answer(list());
        return {
          screens: listed.map(({ first: _first, focused: _focused, ...screen }) => screen),
          primaryId: listed.find((screen) => screen.first)?.id,
          activeId: listed.find((screen) => screen.focused)?.id,
        };
      },
      async focus({ id }, call) {
        options.record(`screens.focus(${id})`, handle, call);
        active = held(id).id;
      },
      async close({ id }, call) {
        options.record(`screens.close(${id})`, handle, call);
        const closing = held(id);
        open.splice(open.indexOf(closing), 1);
        if (active === closing.id) active = open.at(-1)?.id ?? '';
      },
      ...(options.opens
        ? {
            async open(call: EngineCall) {
              options.record('screens.open', handle, call);
              const id = add('');
              return list().find((each) => each.id === id)!;
            },
          }
        : {}),
    }),
  };
}
