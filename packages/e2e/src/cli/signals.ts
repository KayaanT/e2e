import { killManagedProcessGroups } from '../run/managed-process.ts';

export class SignalLadder {
  private readonly graceful = new AbortController();
  private readonly forced = new AbortController();

  get interruptSignal(): AbortSignal {
    return this.graceful.signal;
  }

  get forceSignal(): AbortSignal {
    return this.forced.signal;
  }

  escalate(exit: (code: number) => void = (code) => process.exit(code)): void {
    if (!this.graceful.signal.aborted) {this.graceful.abort();}
    else if (!this.forced.signal.aborted) {this.forced.abort();}
    else {
      killManagedProcessGroups();
      exit(130);
    }
  }

  arm(exit: (code: number) => void = (code) => process.exit(code)): () => void {
    const escalate = (): void => this.escalate(exit);
    process.on('SIGINT', escalate);
    process.on('SIGTERM', escalate);
    return () => {
      process.removeListener('SIGINT', escalate);
      process.removeListener('SIGTERM', escalate);
    };
  }
}
