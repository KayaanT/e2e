import path from 'node:path';
import type { Locator, Point } from 'e2e';

type Box = { x: number; y: number; width: number; height: number };

export async function failure(act: () => unknown): Promise<unknown> {
  try {
    await act();
    return undefined;
  } catch (error) {
    return error;
  }
}

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('node has no box');
  return box;
}

export function centerOf(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export const PREFIX = 'http://127.0.0.1:4271';

export const CROSS = 'http://localhost:4271';

export function content(html: string): string {
  return `/content?html=${Buffer.from(html).toString('base64url')}`;
}

export function asset(name: string): string {
  return path.join(import.meta.dirname, '../app/playwright/assets', name);
}
