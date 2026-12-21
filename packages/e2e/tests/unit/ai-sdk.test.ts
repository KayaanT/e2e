import { describe, expect, it, vi } from 'vitest';

describe('ai-sdk loader cache', () => {
  it('shares the loaded SDK across module realms via the globalThis slot', async () => {
    const first = await import('@e2e-dev/core/lib/agent/ai-sdk');
    await first.loadAiSdk();
    vi.resetModules();
    const second = await import('@e2e-dev/core/lib/agent/ai-sdk');
    expect(second).not.toBe(first);
    expect(() => second.aiSdk()).not.toThrow();
    expect(second.aiSdk()).toBe(await first.loadAiSdk());
  });
});
