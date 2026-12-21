import { scopeStorage } from '@e2e-dev/core/lib/internal/ai-trace';
import { ConfigurationError, errorMessage, providerFailureMessage } from '@e2e-dev/core/lib/internal/errors';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';
import type { AiTraceDocument, AiTraceSnapshot, RecorderOptions } from '@e2e-dev/otel';

export type { AiTraceRecorder } from '@e2e-dev/otel';

export const aiTraceOptions: RecorderOptions = { scopeStorage, redact: processSecrets.redact, providerFailureMessage };

export async function loadAiTraceSdk() {
  try {
    return await import('@e2e-dev/otel');
  } catch (cause) {
    const reason = errorMessage(cause);
    const missing = cause instanceof Error && 'code' in cause && cause.code === 'ERR_MODULE_NOT_FOUND'
      ? /^Cannot find package '([^']+)'/.exec(reason)?.[1] : undefined;
    let message = `--ai-trace could not load @e2e-dev/otel: ${reason}`;
    if (missing === '@e2e-dev/otel') {
      message = '--ai-trace requires @e2e-dev/otel. Run "npm install -D @e2e-dev/otel ai@^7.1.4".';
    } else if (missing === 'ai') {
      message += '. Install ai@^7.1.4, which @e2e-dev/otel needs.';
    }
    throw new ConfigurationError('INVALID_CONFIG', message, { cause });
  }
}

export class AiTraceCollector {
  private readonly resourceSpans: unknown[] = [];
  private failed = false;

  async run<T>(work: () => Promise<T>): Promise<T> {
    const { withAiTrace } = await loadAiTraceSdk();
    return withAiTrace({ ...aiTraceOptions, onSpans: snapshot => this.merge(snapshot) }, work);
  }

  merge(snapshot: AiTraceSnapshot): void {
    if (snapshot.failed) this.failed = true;
    else this.resourceSpans.push(...snapshot.resourceSpans);
  }

  document(): AiTraceDocument {
    if (this.failed) throw new Error('could not serialize the AI trace');
    return { resourceSpans: this.resourceSpans };
  }
}
