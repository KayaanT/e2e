import { afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { loadAiSdk } from '@e2e-dev/core/lib/agent/ai-sdk';

export function runAgentStepsOnFakeTime(): void {
  beforeAll(async () => {
    await import('@e2e-dev/core/lib/agent/default-agent');
    await loadAiSdk();
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setTimerTickMode('nextTimerAsync');
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
