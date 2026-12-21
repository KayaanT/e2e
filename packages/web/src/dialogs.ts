import { EngineError } from '@e2e-dev/core/engine';
import { BackgroundHandlers, isClassified, message } from './support.ts';

/** A native dialog as a test's handler sees it. */
export interface Dialog {
  /** The native dialog kind, independent of its message. */
  readonly type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  /** The dialog's text. */
  readonly message: string;
  /** Accepts the dialog once. */
  accept(text?: string): Promise<void>;
  /** Dismisses the dialog once. */
  dismiss(): Promise<void>;
}

export type DialogHandler = 'accept' | 'dismiss' | ((dialog: Dialog) => void | Promise<void>);

interface NativeDialog {
  type(): string;
  message(): string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
}

interface Registration {
  readonly handler: DialogHandler;
}

export class DialogRouter {
  private registrations: Registration[] = [];

  constructor(private readonly handlers: BackgroundHandlers = new BackgroundHandlers()) {}

  add(handler: DialogHandler): () => void {
    const registration: Registration = { handler };
    this.registrations.push(registration);
    return () => {
      this.registrations = this.registrations.filter((entry) => entry !== registration);
    };
  }

  dispatch(dialog: NativeDialog): Promise<void> {
    const work = this.route(dialog);
    this.handlers.track('dialog', work);
    return work;
  }

  private async route(dialog: NativeDialog): Promise<void> {
    const handler = this.registrations.at(-1)?.handler;
    if (handler === undefined) {
      this.handlers.fail(
        new EngineError(
          'INVALID_STATE',
          `unhandled ${dialog.type()} dialog: ${dialog.message()}`,
          { retryable: false },
        ),
      );
      await dialog.dismiss().catch(() => undefined);
      return;
    }
    let decided = false;
    let answered = false;
    const publicDialog: Dialog = {
      type: dialog.type() as Dialog['type'],
      message: dialog.message(),
      accept: async (text) => {
        decided = true;
        await dialog.accept(text);
        answered = true;
      },
      dismiss: async () => {
        decided = true;
        await dialog.dismiss();
        answered = true;
      },
    };
    try {
      if (handler === 'accept') {await dialog.accept();}
      else if (handler === 'dismiss') {await dialog.dismiss();}
      else {
        await handler(publicDialog);
        if (!decided) {
          await dialog.dismiss().catch(() => undefined);
          this.handlers.fail(
            new EngineError(
              'INVALID_STATE',
              `dialog handler returned without calling accept or dismiss for ${dialog.type()} dialog: ${dialog.message()}`,
              { retryable: false },
            ),
          );
        }
      }
    } catch (cause) {
      this.handlers.fail(
        isClassified(cause)
          ? cause
          : new EngineError('ENGINE_FAILURE', `dialog handler failed: ${message(cause)}`, {
              retryable: false,
              cause,
            }),
      );
      if (!answered) await dialog.dismiss().catch(() => undefined);
    }
  }
}
