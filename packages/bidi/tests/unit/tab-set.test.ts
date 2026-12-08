import { FIRST_SCREEN } from '@e2e-dev/core/engine';
import { describe, expect, it } from 'vitest';
import type { BidiConnection } from '../../src/protocol/connection.ts';
import { Tab } from '../../src/tab.ts';
import { TabSet } from '../../src/tab-set.ts';

const tab = (context: string): Tab => new Tab({} as BidiConnection, context);

describe('TabSet', () => {
  it('makes a tab of the attempt the first when there has been none or none is open, and a tab of the app never', () => {
    const tabs = new TabSet();
    const [app, own, later, afterAll] = [tab('app'), tab('own'), tab('later'), tab('after')];
    tabs.add(app, 'app');
    expect(tabs.isFirst(app)).toBe(false);
    tabs.add(own, 'attempt');
    expect(tabs.named(FIRST_SCREEN)).toBe(own);
    tabs.add(later, 'attempt');
    expect(tabs.isFirst(later)).toBe(false);
    for (const each of [app, own, later]) tabs.drop(each);
    expect(tabs.anyOpen).toBe(false);
    expect(() => tabs.named(FIRST_SCREEN)).toThrow(expect.objectContaining({ code: 'INVALID_STATE', message: expect.stringContaining('no app page is open') }));
    tabs.add(app, 'app');
    expect(() => tabs.named(FIRST_SCREEN)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED', message: 'the first screen, the one `screen` stays on, has closed; context.screens() lists the open ones' }));
    tabs.drop(app);
    tabs.add(afterAll, 'attempt');
    expect(tabs.named(FIRST_SCREEN)).toBe(afterAll);
  });

  it('shows open tabs only', () => {
    const tabs = new TabSet();
    const [open, unknown] = [tab('open'), tab('unknown')];
    tabs.add(open, 'attempt');
    tabs.show(open);
    expect(() => tabs.show(unknown)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    expect(() => tabs.startOver(unknown)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    expect(tabs.shown).toBe(open);
    expect(tabs.isFirst(unknown)).toBe(false);
    tabs.drop(open);
    expect(tabs.shown).toBeUndefined();
    expect(() => tabs.show(open)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
  });

  it('gives each open tab one id, and none to a tab it does not hold', () => {
    const tabs = new TabSet();
    const [first, second] = [tab('first'), tab('second')];
    tabs.add(first, 'attempt');
    tabs.add(second, 'app');
    expect([tabs.idOf(first), tabs.idOf(second)]).toEqual(['tab-1', 'tab-2']);
    tabs.drop(second);
    // Dropped twice: once by the engine closing it, once by the browser saying it closed.
    tabs.drop(second);
    expect(() => tabs.idOf(second)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    // A tab that closed and an id that never named one read the same.
    for (const id of ['tab-2', 'tab-99']) {
      expect(() => tabs.named(id)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED', message: 'the screen has closed; context.screens() lists the open ones' }));
    }
    expect(() => tabs.idOf(tab('unknown'))).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    expect(tabs.open).toEqual([first]);
  });
});
