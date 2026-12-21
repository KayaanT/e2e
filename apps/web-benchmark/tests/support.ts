import type { WebScreen } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Locator, Point } from 'e2e';

export async function openInteractiveExample(screen: WebScreen, path: string): Promise<void> {
  await screen.navigate(path);
  await expect.poll(() => screen.evaluate(() => document.readyState)).toBe('complete');
}

export async function readCode(target: Locator, pattern: RegExp): Promise<string> {
  await expect(target).toContainText(pattern);
  const code = (await target.textContent())?.match(pattern)?.[0];
  if (code === undefined) throw new Error(`the text no longer matches ${pattern}`);
  return code;
}

export async function centerOf(node: Locator): Promise<Point> {
  const box = await node.boundingBox();
  if (box === null) throw new Error('the node has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function failure(act: () => unknown): Promise<unknown> {
  try {
    await act();
    return undefined;
  } catch (error) {
    return error;
  }
}

export function siblingOf(screen: WebScreen, label: string, sibling: string): Locator {
  return screen.locator(
    `xpath=//*[normalize-space(text())=${xpathLiteral(label)}]/following-sibling::${sibling}[1]`,
  );
}

function xpathLiteral(text: string): string {
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  return `concat("${text.split('"').join(`", '"', "`)}")`;
}
