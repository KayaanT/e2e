import { StringDecoder } from 'node:string_decoder';
import { StreamRedactor, type SecretLedger } from '@e2e-dev/core/lib/internal/redact';

export type OutputStream = 'stdout' | 'stderr';

export type OutputSink = (text: string, callback?: () => void) => boolean;

export class SessionOutput {
  private readonly decoders: Readonly<Record<OutputStream, StringDecoder>> = {
    stdout: new StringDecoder('utf8'),
    stderr: new StringDecoder('utf8'),
  };
  private readonly redactor: StreamRedactor;
  private loading = 0;
  private loadFailed = false;
  private calls = 0;
  private held: string[] = [];
  private atLineStart = true;

  constructor(
    private readonly sink: OutputSink,
    ledger: SecretLedger,
    private readonly prefix = 'e2e mcp',
  ) {
    this.redactor = new StreamRedactor(ledger);
  }

  write(stream: OutputStream, chunk: string | Uint8Array, callback?: () => void): boolean {
    const text = typeof chunk === 'string' ? chunk : this.decoders[stream].write(chunk);
    if (this.loading > 0) {
      this.held.push(text);
      if (callback !== undefined) process.nextTick(callback);
      return true;
    }
    return this.emit(this.redactor.push(text), callback);
  }

  log(line: string): void {
    this.emit(`${this.atLineStart ? '' : '\n'}${line}\n`);
  }

  report(line: string): void {
    this.write('stderr', `${this.atLineStart ? '' : '\n'}${line}\n`);
  }

  async withholdDuring<T>(load: () => Promise<T>): Promise<T> {
    this.loading += 1;
    try {
      return await load();
    } catch (cause) {
      this.loadFailed = true;
      throw cause;
    } finally {
      this.loading -= 1;
      if (this.loading === 0) this.releaseHeld();
    }
  }

  trackWork(work: Promise<unknown>): void {
    this.calls += 1;
    void work.then(
      () => this.finishCall(),
      () => this.finishCall(),
    );
  }

  async duringCall<T>(call: () => Promise<T>): Promise<T> {
    this.calls += 1;
    try {
      return await call();
    } finally {
      this.finishCall();
    }
  }

  private finishCall(): void {
    this.calls -= 1;
    if (this.calls === 0 && this.loading === 0) this.emit(this.redactor.flushCut());
  }

  end(): void {
    this.write('stdout', this.decoders.stdout.end());
    this.write('stderr', this.decoders.stderr.end());
    if (this.loading > 0) this.withhold();
    this.emit(this.redactor.flush());
  }

  private releaseHeld(): void {
    if (this.loadFailed) {
      this.withhold();
      return;
    }
    const held = this.held;
    this.held = [];
    for (const text of held) this.emit(this.redactor.push(text));
  }

  private withhold(): void {
    const bytes = this.held.reduce((total, text) => total + Buffer.byteLength(text), 0);
    this.held = [];
    this.loadFailed = false;
    if (bytes > 0) this.log(`${this.prefix}: [warning] withheld ${bytes} bytes of output printed while a config failed to load: its secrets are unknown, so the output cannot be redacted`);
  }

  private emit(text: string, callback?: () => void): boolean {
    if (text === '') {
      if (callback !== undefined) process.nextTick(callback);
      return true;
    }
    this.atLineStart = text.endsWith('\n');
    return this.sink(text, callback);
  }
}

export function redirectProcessOutput(
  output: SessionOutput,
  options: { readonly forwardDrain?: boolean } = {},
): () => void {
  const stdout = process.stdout;
  const stderr = process.stderr;
  const origStdout = stdout.write;
  const origStderr = stderr.write;
  let drainPending = false;
  const forwardDrain = (): void => {
    drainPending = false;
    stdout.emit('drain');
  };
  for (const [stream, name] of [
    [stdout, 'stdout'],
    [stderr, 'stderr'],
  ] as const) {
    stream.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | (() => void), callback?: () => void): boolean => {
      const done = typeof encoding === 'function' ? encoding : callback;
      const text = typeof chunk === 'string' && typeof encoding === 'string' ? Buffer.from(chunk, encoding) : chunk;
      const accepted = output.write(name, text, done);
      if (options.forwardDrain === true && !accepted && stream === stdout && !drainPending) {
        drainPending = true;
        stderr.once('drain', forwardDrain);
      }
      return accepted;
    });
  }
  return () => {
    stdout.write = origStdout;
    stderr.write = origStderr;
    if (drainPending) stderr.off('drain', forwardDrain);
    drainPending = false;
  };
}
