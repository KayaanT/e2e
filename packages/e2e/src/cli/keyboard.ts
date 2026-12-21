import { emitKeypressEvents } from 'node:readline';

export interface Keypress {
  readonly name: string | undefined;
  readonly ctrl: boolean;
  readonly sequence?: string | undefined;
}

type PauseOptions = { readonly interrupt?: boolean };

function isInterruptPress(press: Keypress): boolean {
  return press.ctrl && (press.name === 'c' || press.name === 'd');
}

export class Keyboard<Key> {
  private handler: ((key: Key, press: Keypress) => void) | undefined;
  private readonly onKeypress = (_chunk: unknown, press: Keypress | undefined): void => {
    if (press === undefined || this.handler === undefined) return;
    const key = this.keyOf(press);
    if (key !== undefined) this.handler(key, press);
  };
  private readonly onInterruptOnly = (_chunk: unknown, press: Keypress | undefined): void => {
    if (press === undefined || !isInterruptPress(press)) return;
    const key = this.keyOf(press);
    if (key !== undefined) this.handler?.(key, press);
  };
  private readonly restore = (): void => {
    this.stdin.setRawMode?.(false);
  };

  constructor(
    private readonly stdin: NodeJS.ReadStream,
    private readonly keyOf: (press: Keypress) => Key | undefined,
  ) {
    emitKeypressEvents(stdin);
  }

  listen(handler: (key: Key, press: Keypress) => void): void {
    this.handler = handler;
    process.on('exit', this.restore);
    this.resume();
  }

  resume(): void {
    this.stdin.off('keypress', this.onInterruptOnly);
    this.stdin.setRawMode?.(true);
    this.stdin.on('keypress', this.onKeypress);
    this.stdin.resume();
  }

  pause({ interrupt = true }: PauseOptions = {}): void {
    this.stdin.off('keypress', this.onKeypress);
    if (interrupt) {
      this.stdin.on('keypress', this.onInterruptOnly);
    }
    this.stdin.setRawMode?.(false);
  }

  suspend(): void {
    if (process.platform === 'win32') return;
    this.pause();
    setTimeout(() => this.resume(), 0);
    process.kill(0, 'SIGTSTP');
  }

  close(): void {
    this.stdin.off('keypress', this.onKeypress);
    this.stdin.off('keypress', this.onInterruptOnly);
    this.stdin.setRawMode?.(false);
    this.stdin.pause();
    process.off('exit', this.restore);
  }
}
