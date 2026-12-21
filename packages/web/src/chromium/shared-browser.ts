import { EngineError, raceAbort } from '@e2e-dev/core/engine';
import type { LaunchedChromium } from './launch.ts';

export class ChromiumConnection {
  private browser: LaunchedChromium | undefined;
  private pending: Promise<LaunchedChromium> | undefined;
  private readonly lifetime = new AbortController();
  private closing: Promise<void> | undefined;

  acquire(open: (signal: AbortSignal) => Promise<LaunchedChromium>, signal: AbortSignal): Promise<LaunchedChromium> {
    return raceAbort(async () => {
      if (this.lifetime.signal.aborted) throw new EngineError('INVALID_STATE', 'the browser connection was disposed', { retryable: false });
      if (this.browser?.isConnected()) return this.browser;
      this.pending ??= open(this.lifetime.signal).then((browser) => {
        this.browser = browser;
        return browser;
      }).finally(() => { this.pending = undefined; });
      const browser = await this.pending;
      if (this.lifetime.signal.aborted) throw new EngineError('INVALID_STATE', 'the browser connection was disposed', { retryable: false });
      return browser;
    }, signal, 'browser acquisition');
  }

  dispose(): Promise<void> {
    this.lifetime.abort();
    return this.closing ??= this.close();
  }

  private async close(): Promise<void> {
    await this.pending?.catch(() => undefined);
    await this.browser?.close();
    this.browser = undefined;
  }
}
