import type { WebScreen } from '../../src/index.ts';

declare const screen: WebScreen;
void (screen.keyboard.down('Shift') satisfies Promise<void>);
void (screen.keyboard.up('Shift') satisfies Promise<void>);
// @ts-expect-error key names must be strings
void screen.keyboard.down(42);
