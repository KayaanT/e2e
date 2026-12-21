import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import type { MobileContext } from '@e2e-dev/mobile';
import type { Agent, AgentParam, Screen } from 'e2e';
import { credentials } from 'e2e';
import { expect, openScenario, test } from '../tests/fixtures.ts';

interface Scenario {
  readonly name: string;
  readonly goal: string;
  readonly success: string | RegExp;
  readonly gap?: string;
  readonly platforms?: readonly ('ios' | 'android')[];
  readonly maxSteps?: number;
  readonly live?: true;
  readonly pixels?: true;
  readonly prepare?: (fixtures: { device: MobileContext; platform: string }) => void | Promise<void>;
  readonly params?: () => Readonly<Record<string, AgentParam>>;
}

async function resetMicrophonePermission({ device, platform }: { device: MobileContext; platform: string }): Promise<void> {
  if (platform === 'ios') await device.setPermission('microphone', 'reset');
}

function receiptCaptureTime(): string {
  return `${new Date().getFullYear()}:10:15 10:27:00`;
}

function datedReceipt(time: string): Buffer {
  const png = readFileSync(resolve(import.meta.dirname, '../assets/icon.png'));
  const exif = Buffer.alloc(64);
  exif.write('MM', 0, 'latin1');
  exif.writeUInt16BE(42, 2);
  exif.writeUInt32BE(8, 4);
  exif.writeUInt16BE(1, 8);
  exif.writeUInt16BE(0x8769, 10);
  exif.writeUInt16BE(4, 12);
  exif.writeUInt32BE(1, 14);
  exif.writeUInt32BE(26, 18);
  exif.writeUInt16BE(1, 26);
  exif.writeUInt16BE(0x9003, 28);
  exif.writeUInt16BE(2, 30);
  exif.writeUInt32BE(20, 32);
  exif.writeUInt32BE(44, 36);
  exif.write(time, 44, 'latin1');
  const type = Buffer.from('eXIf', 'latin1');
  const chunk = Buffer.alloc(12 + exif.length);
  chunk.writeUInt32BE(exif.length, 0);
  type.copy(chunk, 4);
  exif.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, exif])), 8 + exif.length);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

function bootedSimulators(): { udid: string; dataPath: string }[] {
  const booted = execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { encoding: 'utf8' });
  const devices = JSON.parse(booted) as { devices: Record<string, { udid: string; state: string; dataPath: string }[]> };
  return Object.values(devices.devices)
    .flat()
    .filter((device) => device.state === 'Booted');
}

const localized = new Set<string>();
function setSimulatorLocale(): void {
  for (const { udid } of bootedSimulators()) {
    if (localized.has(udid)) continue;
    execFileSync('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', '-g', 'AppleLocale', 'en_US']);
    execFileSync('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', '-g', 'AppleLanguages', '-array', 'en']);
    execFileSync('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', '-g', 'AppleICUForce24HourTime', '-bool', 'NO']);
    localized.add(udid);
  }
}

function seedReceiptPhoto(): void {
  const time = receiptCaptureTime();
  const pending = bootedSimulators()
    .map((device) => ({ device, marker: resolve(device.dataPath, 'Media', 'e2e-mobile-benchmark-receipt') }))
    .filter(({ marker }) => readMarker(marker) !== time);
  if (pending.length === 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'e2e-receipt-'));
  try {
    const photo = join(dir, 'icon.png');
    writeFileSync(photo, datedReceipt(time));
    for (const { device, marker } of pending) {
      execFileSync('xcrun', ['simctl', 'addmedia', device.udid, photo]);
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(marker, time);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readMarker(marker: string): string | undefined {
  try {
    return readFileSync(marker, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'Login Form',
    goal: 'log in with the given username and password',
    success: 'Logged in successfully',
    params: () => {
      const account = credentials.user('benchmark');
      return { username: account.username, password: account.password };
    },
  },
  {
    name: 'Infinite Scroll List',
    goal: 'scroll the paginated list until Item 137 appears, then tap it',
    success: 'Found item 137',
    maxSteps: 60,
  },
  {
    name: 'Modal Flow',
    goal: 'open the modal, continue, and confirm the alert that follows',
    success: 'Flow completed',
  },
  {
    name: 'Bottom Tabs',
    goal: 'go to the Actions tab and complete the action there',
    success: 'Action completed',
  },
  {
    name: 'Text Input Variations',
    goal: 'fill the username, the 4-digit PIN, and at least ten characters of notes, then submit',
    success: 'Form submitted',
  },
  {
    name: 'Broken Accessibility',
    goal: 'complete the flow the screen describes until it says Access granted',
    success: 'Access granted',
    pixels: true,
    live: true,
  },
  {
    name: 'Vision Only',
    goal: 'complete the flow the screen describes until it says Sequence complete',
    success: 'Sequence complete',
    pixels: true,
  },
  {
    name: 'Gestures',
    goal: 'long-press the first target, swipe the card left, then double-tap the last target',
    success: 'All gestures completed',
  },
  {
    name: 'Async States',
    goal: 'wait for the screen to load, scroll up on the reward area to refresh it, then claim the reward',
    success: 'Reward claimed',
  },
  {
    name: 'Debounced Search',
    goal: 'search for Benchmark Target and select exactly that result once it loads',
    success: 'Selected Benchmark Target',
  },
  {
    name: 'Huge Virtualized List',
    goal: 'scroll to Row 0512 and tap it; the list has 600 rows and off-screen rows are not in the tree',
    success: 'Found Row 0512',
    maxSteps: 80,
    platforms: ['android'],
  },
  {
    name: 'Flattened Registration Form',
    goal: 'fill the registration form with first name Ada, last name Lovelace, email ada@example.com, and password Lovelace1815, then sign up until it says Account created',
    success: 'Account created',
    pixels: true,
  },
  {
    name: 'Flattened Login',
    goal: 'log in with the email and password the screen shows as a hint',
    success: 'Logged in successfully',
    pixels: true,
    live: true,
  },
  {
    name: 'Sticky Chrome Target',
    goal: 'scroll down to the Accept terms button under the sticky footer, accept the terms, then tap Continue in the footer',
    success: 'Terms accepted',
  },
  {
    name: 'WebView Accessibility',
    goal: 'read the coupon code inside the web view, enter it in the web form, accept the terms, and apply it',
    success: 'Coupon applied',
    live: true,
  },
  {
    name: 'Permission Prompt',
    goal: 'request microphone access and allow it in the system dialog',
    success: 'Microphone enabled',
    prepare: resetMicrophonePermission,
  },
  {
    name: 'Photo Picker',
    goal: 'choose a photo and pick the most recent one from the library so it is attached as the receipt',
    success: /^Receipt attached/,
    platforms: ['ios'],
    prepare: seedReceiptPhoto,
  },
  {
    name: 'Product Catalog',
    goal: 'open Trail Mix 500 g (not a look-alike), set the quantity to 2, add it to the cart, then open the cart',
    success: 'Order ready: 2 × Trail Mix 500 g',
  },
  {
    name: 'Error Recovery',
    goal: 'retry the failed load, then delete the draft and confirm',
    success: 'Draft deleted',
  },
  {
    name: 'Choice Controls',
    goal: 'order a Medium pizza with exactly Cheese and Olives, enable rush delivery, dismiss the keyboard, and place the order',
    success: 'Order placed: Medium with Cheese, Olives (rush)',
  },
  {
    name: 'Stripe PaymentSheet',
    goal: 'open the checkout and pay with the Stripe test card 4242 4242 4242 4242, expiry 12/34, CVC 123',
    success: 'Stripe test payment completed',
    maxSteps: 40,
    platforms: ['ios'],
  },
  {
    name: 'Sequential Onboarding',
    goal: 'complete the signup wizard with the email, name, and phone the screen asks for, dismissing the keyboard before each Continue',
    success: 'Onboarding complete',
    platforms: ['android'],
  },
  {
    name: 'Apple Pay',
    goal: 'start the Apple Pay payment and authorize it in the sheet that appears; the sheet is not in the tree, use the screenshot',
    success: 'Payment complete: $8.99',
    platforms: ['ios'],
  },
  {
    name: 'Apple Pay Billing Address',
    goal: 'start the Apple Pay payment, fill the billing address the sheet asks for, and pay; the sheet is not in the tree, use the screenshot',
    success: 'Payment complete: $8.99',
    platforms: ['ios'],
    maxSteps: 40,
    ...(process.env.CI === 'true'
      ? { gap: "the CI simulator's Apple Pay sheet skips the billing-address step, so the scenario cannot be completed there" }
      : {}),
  },
];

async function complete(
  scenario: Scenario,
  { agent, context, platform, screen }: { agent: Agent; context: MobileContext; platform: string; screen: Screen },
): Promise<void> {
  if (platform === 'ios') setSimulatorLocale();
  await scenario.prepare?.({ device: context, platform });
  await openScenario(context, scenario.name);
  const instruction = scenario.pixels === true
    ? `Complete this scenario as the screen instructs: ${scenario.goal}. The screen lists nothing useful; take a screenshot and work from it.`
    : `Complete this scenario as the screen instructs: ${scenario.goal}`;
  await agent.act(instruction, {
    ...(scenario.maxSteps === undefined ? {} : { maxSteps: scenario.maxSteps }),
    ...(scenario.params === undefined ? {} : { params: scenario.params() }),
  });
  if (scenario.pixels === true) {
    await agent.assert(`the screen shows the text "${String(scenario.success)}"`, { vision: 'only' });
    return;
  }
  await expect(screen.getByTestId('success-message')).toHaveText(scenario.success);
}

for (const scenario of SCENARIOS) {
  test(
    `act completes ${scenario.name}`,
    {
      tags: [scenario.name, ...(scenario.live === true ? ['live'] : [])],
      ...(scenario.gap === undefined ? {} : { skip: scenario.gap }),
      ...(scenario.platforms === undefined ? {} : { platforms: scenario.platforms }),
    },
    ({ agent, context, platform, screen }) => complete(scenario, { agent, context, platform, screen }),
  );
}
