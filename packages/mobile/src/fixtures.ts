/** The fixtures a `mobile()` target contributes, as types only. */

import type { ActionOptions, Context, Keyboard, Screen } from '@e2e-dev/core';
import type { Device } from './device.ts';

/** The keyboard of a phone's screen: the on-screen one can be put away. */
export interface MobileKeyboard extends Keyboard {
  /** Hides the on-screen keyboard. Does nothing when none is shown. */
  dismiss(options?: ActionOptions): Promise<void>;
}

/** `screen` on a mobile target: the app on the device. */
export interface MobileScreen extends Screen {
  readonly keyboard: MobileKeyboard;
}

/** `context` on a mobile target: the app on one device, with its one screen. Without `create()`: the engine hosts one context per test. */
export interface MobileContext extends Omit<Context, 'create'> {
  readonly screen: MobileScreen;
}

/** What a session on a `mobile()` target holds: the `device` fixture, and its own `context` and `screen`. */
export interface MobileFixtures {
  readonly device: Device;
  readonly context: MobileContext;
  readonly screen: MobileScreen;
}

/** The fixtures of a `mobile()` target that last for a test: `context` is made per test, over the worker's device. */
export type MobileTestFixtures = Pick<MobileFixtures, 'context'>;

/** The fixtures of a `mobile()` target that a worker keeps between tests, as the device keeps its state. */
export type MobileWorkerFixtures = Omit<MobileFixtures, 'context'>;
