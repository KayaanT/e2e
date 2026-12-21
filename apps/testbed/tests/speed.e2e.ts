import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Locator } from 'e2e';

const TAPS = 40;
const FILLS = 20;
const READS = 20;
const ACTION_RATIO = 20;
const ACTION_FLOOR_MS = 100;

async function readCost(locator: Locator): Promise<number> {
  const started = Date.now();
  for (let i = 0; i < READS; i += 1) await locator.count();
  return (Date.now() - started) / READS;
}

function budget(readMs: number): number {
  return Math.max(ACTION_FLOOR_MS, ACTION_RATIO * readMs);
}

function verdict(action: string, perActionMs: number, readMs: number): string {
  return `${perActionMs.toFixed(1)} ms per ${action} against a ${budget(readMs).toFixed(1)} ms budget (a read costs ${readMs.toFixed(1)} ms)`;
}

test.describe('deterministic speed floor', { tags: ['speed'] }, () => {
  test('forty taps each cost no more than a few locator reads', async ({ screen }) => {
    await screen.navigate('/speed');
    const increment = screen.getByRole('button', 'Increment');
    const readMs = await readCost(increment);

    const started = Date.now();
    for (let i = 0; i < TAPS; i += 1) await increment.tap();
    const perTap = (Date.now() - started) / TAPS;

    await expect(screen.getByRole('status', 'Count')).toHaveText(String(TAPS));
    expect(perTap, verdict('tap', perTap, readMs)).toBeLessThanOrEqual(budget(readMs));
  });

  test('twenty fills each cost no more than a few locator reads', async ({ screen }) => {
    await screen.navigate('/speed');
    const echo = screen.getByLabel('Echo');
    const readMs = await readCost(echo);

    const started = Date.now();
    for (let i = 0; i < FILLS; i += 1) await echo.fill(`value ${i}`);
    const perFill = (Date.now() - started) / FILLS;

    await expect(screen.getByRole('status', 'Echoed')).toHaveText(`value ${FILLS - 1}`);
    expect(perFill, verdict('fill', perFill, readMs)).toBeLessThanOrEqual(budget(readMs));
  });
});
