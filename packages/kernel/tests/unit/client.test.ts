import { APIUserAbortError } from '@onkernel/sdk';
import { expect, it, vi } from 'vitest';
import { kernelBrowsers } from '../../src/client.ts';

it('stops a cancelled create on a 429 without waiting for the SDK retry', async () => {
  const controller = new AbortController();
  const sent = new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    controller.abort();
    return new Response(null, { status: 429, headers: { 'retry-after': '30' } });
  });
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const result = kernelBrowsers('test').create({}, controller.signal).catch((cause: unknown) => cause);
    await sent;
    await vi.runAllTimersAsync();
    expect(await result).toBeInstanceOf(APIUserAbortError);
    expect(Date.now()).toBe(start);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    fetch.mockRestore();
  }
});
