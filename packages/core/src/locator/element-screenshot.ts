import { rmSync } from 'node:fs';
import type { LocatorExpression, SemanticNode, ViewportSize } from '../engine/surface.ts';
import { asEngineError, TestError } from '../internal/errors.ts';
import { cutScreenshotFile } from '../internal/screenshot-region.ts';
import { pollReads, type ReadWindow } from '../internal/time.ts';
import { artifactFile, requireScreenshot } from '../run/artifacts.ts';
import { isNodeVisible, locatorDetails, translateLocatorError, type LocatorEngine } from './engine.ts';
import { describeExpression } from './expression.ts';

type Box = NonNullable<SemanticNode['rect']>;

export async function captureMatch(
  engine: LocatorEngine,
  artifactsDir: string,
  expression: LocatorExpression,
  label: string | undefined,
): Promise<string> {
  const deadline = engine.deadline();
  const scrolls = engine.session.actions.has('scrollIntoView');
  if (scrolls) await engine.performUntil(expression, { kind: 'scrollIntoView' }, deadline);
  const shown = describeExpression(expression);
  let kept: string | undefined;
  let missing = `locator did not become visible with a box to capture: ${shown}`;
  const boxOf = async (reads: ReadWindow): Promise<Box | undefined> => {
    const { node } = await engine.tryRead(expression, reads);
    return isNodeVisible(node) ? node.rect : undefined;
  };
  const viewportOf = async (reads: ReadWindow): Promise<ViewportSize> =>
    (await reads.read((timeoutMs) => engine.session.observe(engine.readOperation(timeoutMs)))).viewport;
  await pollReads({
    deadline,
    signal: engine.signal,
    negated: false,
    reads: engine.reads(deadline),
    evaluate: async (reads) => {
      if (deadline.expired()) return false;
      let file: string | undefined;
      try {
        const before = await boxOf(reads);
        if (before === undefined) return false;
        const viewport = await viewportOf(reads);
        if (visiblePart(before, viewport) === undefined) {
          missing = `locator is outside the viewport, so it has no pixels to capture: ${shown}`;
          if (scrolls && !deadline.expired()) await engine.performUntil(expression, { kind: 'scrollIntoView' }, deadline);
          return false;
        }
        if (deadline.expired()) return false;
        const relative = await requireScreenshot(engine.session.artifacts, 'locator.screenshot()')(label, engine.operationWithin(deadline));
        file = artifactFile(artifactsDir, relative);
        const after = await boxOf(reads);
        const settled = await viewportOf(reads);
        if (after === undefined || !sameBox(before, after) || settled.width !== viewport.width || settled.height !== viewport.height) {
          missing = `locator or the viewport kept moving while its screenshot was taken: ${shown}`;
          return false;
        }
        const visible = visiblePart(after, viewport);
        if (visible === undefined || !(await cutScreenshotFile(file, viewport.width, visible, 'locator.screenshot()', engine.signal))) {
          missing = `locator is outside the screenshot the engine took, so it has no pixels to capture: ${shown}`;
          return false;
        }
        kept = relative;
        return true;
      } catch (cause) {
        if (asEngineError(cause)?.retryable === true && !deadline.expired()) return false;
        throw translateLocatorError(cause, expression);
      } finally {
        if (file !== undefined && kept === undefined) rmSync(file, { force: true });
      }
    },
    onTimeout: (cause) =>
      new TestError('LOCATOR_NOT_FOUND', missing, {
        details: locatorDetails(expression, deadline.elapsed()),
        ...(cause === undefined ? {} : { cause }),
      }),
  });
  return kept!;
}

function sameBox(a: Box, b: Box): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function visiblePart(box: Box, size: ViewportSize): Box | undefined {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const width = Math.min(size.width, box.x + box.width) - x;
  const height = Math.min(size.height, box.y + box.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
