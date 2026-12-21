import { ConfigurationError, EngineError, InfrastructureError, TestError } from '@e2e-dev/core/engine';
import { closedWindow } from './errors.ts';

/** An `alert` or `confirm` as a test's handler sees it. Electron has no `prompt`. */
export interface Dialog {
  readonly type: 'alert' | 'confirm';
  /** The dialog's text. */
  readonly message: string;
  /** Accepts the dialog once, as clicking OK does. */
  accept(): Promise<void>;
  /** Dismisses the dialog once. */
  dismiss(): Promise<void>;
}

export type DialogHandler = 'accept' | 'dismiss' | ((dialog: Dialog) => void | Promise<void>);

export interface OpenDialog {
  readonly type: 'alert' | 'confirm';
  readonly message: string;
  answer(accept: boolean): Promise<void>;
}

function classified(cause: unknown): cause is Error {
  return cause instanceof EngineError || cause instanceof TestError || cause instanceof ConfigurationError || cause instanceof InfrastructureError;
}

export class DialogRouter {
  private registrations: { readonly handler: DialogHandler }[] = [];
  private running = new Set<Promise<void>>();

  constructor(private readonly onError: (error: Error) => void = () => undefined) {}

  add(handler: DialogHandler): () => void {
    const registration = { handler };
    this.registrations.push(registration);
    return () => {
      this.registrations = this.registrations.filter((each) => each !== registration);
    };
  }

  async settled(): Promise<void> {
    await Promise.all(this.running);
  }

  dispatch(dialog: OpenDialog): void {
    const work = this.route(dialog).catch(() => undefined);
    const { running } = this;
    running.add(work);
    void work.then(() => running.delete(work));
  }

  private async route(dialog: OpenDialog): Promise<void> {
    const handler = this.registrations.at(-1)?.handler;
    const { type, message } = dialog;
    const fail = (error: Error): void => {
      try {
        this.onError(error);
      } catch {
      }
    };
    if (handler === undefined) {
      fail(new EngineError('INVALID_STATE', `unhandled ${type} dialog: ${message}; answer it with context.onDialog('accept'), 'dismiss', or a handler`, { retryable: false }));
      await dialog.answer(false).catch(() => undefined);
      return;
    }
    let decided = false;
    let answered = false;
    let refused: unknown;
    const answer = async (accept: boolean): Promise<void> => {
      decided = true;
      try {
        await dialog.answer(accept);
      } catch (cause) {
        refused = cause;
        throw cause;
      }
      answered = true;
    };
    try {
      if (typeof handler === 'string') await answer(handler === 'accept');
      else await handler({ type, message, accept: () => answer(true), dismiss: () => answer(false) });
      if (decided) return;
      await dialog.answer(false).catch(() => undefined);
      fail(new EngineError('INVALID_STATE', `dialog handler returned without calling accept or dismiss for ${type} dialog: ${message}`, { retryable: false }));
    } catch (cause) {
      if (!answered) await dialog.answer(false).catch(() => undefined);
      if (cause === refused && closedWindow(cause)) return;
      const reason = cause instanceof Error ? cause.message : String(cause);
      if (typeof handler === 'string') fail(new EngineError('ENGINE_FAILURE', `could not ${handler} the ${type} dialog: ${reason}`, { retryable: false, cause }));
      else fail(classified(cause) ? cause : new EngineError('ENGINE_FAILURE', `dialog handler failed: ${reason}`, { retryable: false, cause }));
    }
  }
}
