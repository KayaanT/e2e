import { resolveExpression, type SemanticNode } from '@e2e-dev/core/lib/engine/index';
import type { ScreenScope } from '@e2e-dev/core/lib/types';
import { screenOver } from './screen-over.ts';
import { snapshot } from './snapshot.ts';

export const SCREEN_FIXTURE_TIMEOUT_MS = 300;

export async function createScreenFixture(nodes: readonly SemanticNode[]): Promise<ScreenScope> {
  const { screen } = await screenOver({
    locate: (expression) => resolveExpression(expression, nodes),
    observe: () => snapshot(nodes),
    timeoutMs: SCREEN_FIXTURE_TIMEOUT_MS,
  });
  return screen;
}
