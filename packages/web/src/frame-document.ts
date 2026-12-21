import type { ElementHandle, Frame } from 'playwright-core';

export async function hasReadableDocument(frame: Frame, owner?: ElementHandle): Promise<boolean> {
  if (frame.url() !== '' || frame.parentFrame() === null) return true;
  if (owner !== undefined) return parentReadsDocument(owner);
  const fetched = await frame.frameElement().catch(() => null);
  if (fetched === null) return true;
  try {
    return await parentReadsDocument(fetched);
  } finally {
    await fetched.dispose().catch(() => undefined);
  }
}

export async function readableFrames(frames: readonly Frame[]): Promise<Frame[]> {
  const readable = await Promise.all(frames.map((frame) => hasReadableDocument(frame)));
  return frames.filter((_, index) => readable[index]);
}

function parentReadsDocument(owner: ElementHandle): Promise<boolean> {
  return owner.evaluate((element) => 'contentDocument' in element && element.contentDocument !== null).catch(() => true);
}
