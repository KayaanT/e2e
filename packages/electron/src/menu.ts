import { EngineError, pollCondition, TestError } from '@e2e-dev/core/engine';
import type { Budget } from './budget.ts';
import { driverCall, type DesktopDriver, type RawMenuItem, type RawMenuLevelItem } from './desktop-driver.ts';
import { notActionable } from './errors.ts';
import type { ElectronMenuItem } from './fixtures.ts';
import { nativeCombo } from './native-keys.ts';

function pressable(shortcut: string): boolean {
  try {
    nativeCombo(shortcut);
    return true;
  } catch {
    return false;
  }
}

export function menuItems(raw: readonly RawMenuItem[]): ElectronMenuItem[] {
  return raw.map((item) => ({
    label: item.title,
    enabled: item.enabled,
    checked: item.checked,
    ...(item.shortcut === undefined || !pressable(item.shortcut) ? {} : { shortcut: item.shortcut }),
    ...(item.submenu === undefined ? {} : { submenu: menuItems(item.submenu) }),
  }));
}

export type MenuMatch =
  | { readonly kind: 'item'; readonly labels: string[]; readonly titles: string[][] }
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'ambiguous'; readonly reason: string };

function matches(label: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') return label === pattern;
  return new RegExp(pattern).test(label);
}

function quoted(path: readonly string[]): string {
  return path.map((label) => JSON.stringify(label)).join(' > ');
}

export async function matchMenuPath(readLevel: (labels: readonly string[]) => Promise<readonly RawMenuLevelItem[]>, path: readonly (string | RegExp)[]): Promise<MenuMatch> {
  const labels: string[] = [];
  const titles: string[][] = [];
  for (const [index, pattern] of path.entries()) {
    const level = await readLevel([...labels]);
    titles.push(level.map((item) => item.title));
    const found = level.filter((item) => matches(item.title, pattern));
    const shown = quoted([...labels, String(pattern)]);
    if (found.length > 1) return { kind: 'ambiguous', reason: `${shown} matches ${found.length} items (${found.map((item) => JSON.stringify(item.title)).join(', ')}): name one exactly` };
    const [item] = found;
    if (item === undefined) return { kind: 'none', reason: `the menu has no item ${shown}` };
    labels.push(item.title);
    const last = index === path.length - 1;
    if (!last && !item.hasSubmenu) return { kind: 'none', reason: `${quoted(labels)} opens no submenu` };
    if (last && item.hasSubmenu) return { kind: 'none', reason: `${quoted(labels)} opens a submenu: name an item in it` };
    if (last && !item.enabled) return { kind: 'none', reason: `${quoted(labels)} is disabled` };
  }
  return { kind: 'item', labels, titles };
}

export async function pressMenuPath(driver: DesktopDriver, budget: Budget, pid: number, path: readonly (string | RegExp)[]): Promise<void> {
  let reason = 'the menu bar was not read in time';
  await pollCondition({
    deadline: budget.waits,
    signal: budget.call.signal,
    negated: false,
    evaluate: async () => {
      let match: MenuMatch;
      try {
        match = await matchMenuPath((labels) => driverCall(driver, budget, false, ({ timeoutMs }) => driver.menuLevel({ pid, path: [...labels], timeoutMs })), path);
      } catch (cause) {
        if (!(cause instanceof EngineError) || cause.code !== 'NOT_ACTIONABLE') throw cause;
        reason = cause.message;
        return false;
      }
      if (match.kind === 'ambiguous') throw new TestError('INVALID_ARGUMENT', `app.menu.click: ${match.reason}`);
      if (match.kind === 'none') {
        reason = match.reason;
        return false;
      }
      try {
        await driverCall(driver, budget, true, (call) => driver.menuClick({ pid, path: match.labels, titles: match.titles, ...call }));
      } catch (cause) {
        if (!(cause instanceof EngineError) || cause.code !== 'NOT_ACTIONABLE') throw cause;
        reason = cause.message;
        return false;
      }
      return true;
    },
    onTimeout: () => notActionable(`app.menu.click: ${reason}`),
  });
}
