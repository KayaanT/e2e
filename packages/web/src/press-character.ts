import type { Page } from 'playwright-core';
import { EngineError, parseKey, type KeyModifier } from '@e2e-dev/core/engine';
import type { BrowserName } from './browser-connection.ts';
import type { ConnectionBudget } from './operation-budget.ts';
import type { ActionTarget } from './support.ts';

const US_LAYOUT_CHARACTER = /^[ -~]$/;

const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;

export interface CharacterPress {
  readonly character: string;
  readonly modifiers: readonly KeyModifier[];
}

export function requireCharacterPress(key: string, browser: BrowserName): CharacterPress | undefined {
  const parsed = parseKey(key);
  if (parsed?.key.kind !== 'char' || US_LAYOUT_CHARACTER.test(parsed.key.char)) return undefined;
  if (browser !== 'chromium') {
    throw new EngineError(
      'UNSUPPORTED_CAPABILITY',
      `press cannot send "${parsed.key.char}" on ${browser}: only Chromium presses a character that is not on a US keyboard. Enter it with fill or pressSequentially.`,
      { retryable: false },
    );
  }
  return { character: parsed.key.char, modifiers: parsed.modifiers };
}

export async function pressCharacterOn(target: ActionTarget, page: Page, press: CharacterPress, operation: ConnectionBudget, checkpoint: () => void): Promise<void> {
  if (target.kind === 'locator') await target.locator.focus({ timeout: operation.timeoutMs });
  else await target.element.focus();
  await pressCharacter(page, press, checkpoint);
}

export async function pressCharacter(page: Page, press: CharacterPress, checkpoint: () => void): Promise<void> {
  const { character } = press;
  const cdp = await page.context().newCDPSession(page);
  const held: KeyModifier[] = [];
  try {
    checkpoint();
    try {
      for (const modifier of press.modifiers) {
        await page.keyboard.down(modifier);
        held.push(modifier);
      }
      const modifiers = press.modifiers.reduce((bits, modifier) => bits | MODIFIER_BITS[resolveModifier(modifier)], 0);
      const text = press.modifiers.every((modifier) => modifier === 'Shift') ? { text: character, unmodifiedText: character } : {};
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: character, modifiers, ...text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: character, modifiers });
    } catch (cause) {
      await release(page, held).catch(() => undefined);
      throw cause;
    }
    await release(page, held);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function release(page: Page, held: readonly KeyModifier[]): Promise<void> {
  const failures: unknown[] = [];
  for (const modifier of held.toReversed()) await page.keyboard.up(modifier).catch((cause: unknown) => { failures.push(cause); });
  if (failures.length > 0) throw failures[0];
}

function resolveModifier(modifier: KeyModifier): keyof typeof MODIFIER_BITS {
  if (modifier !== 'ControlOrMeta') return modifier;
  return process.platform === 'darwin' ? 'Meta' : 'Control';
}
