import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import picocolors from 'picocolors';
import type { z } from 'zod';
import { classifyError, codedMessage, ConfigurationError, errorMessage, exitCodeForCategory } from '@e2e-dev/core/lib/internal/errors';
import { claimSocket, isSocketListening } from '../internal/local-socket.ts';
import { bounded } from '../report/format.ts';
import type { RunEventSink } from '../run/events.ts';
import { writeTerminal } from '../run/process-output.ts';
import type { RunOptions, RunOutcome } from '../run/runner.ts';
import type { OutputStream, RunnerOutput } from '../run/process-output.ts';
import type { BeforeStep, HeldStep, StepHoldContext, StepPrompt } from '../run/step-hold.ts';
import type { AttachReply, HeldTestAttachment } from '../run/step-attachment-wire.ts';
import { parseLine, readSocketLines, stepAddress, type StepAction, type StepAddress } from '../run/step-socket.ts';
import type { Keyboard } from './keyboard.ts';
import type { SignalLadder } from './signals.ts';
import type { StepKeyboard } from './step-viewer.ts';

type Wire = typeof import('./step-control-wire.ts');
type StepRequest = z.infer<Wire['StepRequest']>;
type StepReply = z.infer<Wire['StepReply']>;
type AttachRequest = z.infer<Wire['AttachRequest']>;

function loadWire(): Promise<Wire> {
  return import('./step-control-wire.ts');
}

type UnseenPrompt = {
  readonly prompt: StepPrompt;
  readonly readScreen: StepHoldContext['readScreen'];
};

type PauseKeyboardOptions = {
  readonly holdSteps?: boolean;
  readonly interrupt?: () => void;
};

const IDLE_STOP_MS = 30 * 60_000;
const JOIN_MS = 100;
const CONNECT_POLL_MS = 100;
const FLUSH_MS = 5_000;
const ENDED = 'The stepped run has ended.\n';
const RUN_ENDED = 'The run has ended.\n';
const ALREADY_GOING = 'another run in this directory is already controlled with e2e run --step: continue it with e2e run --step next or rest, or end it with e2e run --step stop';
const ALREADY_GOING_AT_PAUSE = 'another run in this directory is already controlled with e2e run --step; end it with e2e run --step stop, or run this test in a terminal';

function ask(wire: Wire, socket: string, request: StepRequest): Promise<StepReply | 'absent' | 'closed'> {
  return new Promise((resolve) => {
    let received = '';
    let connected = false;
    const connection = net.connect(socket, () => {
      connected = true;
      connection.write(`${JSON.stringify(request)}\n`);
    });
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      received += chunk;
    });
    connection.on('error', () => undefined);
    connection.on('close', () => {
      if (!connected) {
        resolve('absent');
        return;
      }
      resolve(parseLine(received, wire.StepReply) ?? 'closed');
    });
  });
}

function readSince(file: string, offset: number): { readonly text: string; readonly offset: number } {
  try {
    const all = fs.readFileSync(file);
    return { text: all.subarray(offset).toString('utf8'), offset: Math.max(offset, all.length) };
  } catch {
    return { text: '', offset };
  }
}

export async function startStepped(address: StepAddress, args: readonly string[]): Promise<number> {
  if (await isSocketListening(address.socket)) {
    throw new ConfigurationError('RUNNER_BUSY', ALREADY_GOING);
  }
  const wire = await loadWire();
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  const serveArgs = [...args.slice(0, end), '--step-serve', address.log, ...args.slice(end)];
  const log = fs.openSync(address.log, 'w', 0o600);
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, ...serveArgs], {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
  fs.closeSync(log);
  const exited = new Promise<number>((resolve) => {
    child.once('exit', (code) => resolve(code ?? 1));
    child.once('error', () => resolve(2));
  });
  process.stdout.write('No terminal, so the run goes on in the background. Drive it from this directory with e2e run --step next, rest, or stop.\n');
  for (;;) {
    const answer = await ask(wire, address.socket, { action: 'next', log: address.log });
    if (typeof answer === 'object') {
      child.unref();
      process.stdout.write(answer.text);
      return answer.exitCode;
    }
    const code = await Promise.race([exited, sleep(CONNECT_POLL_MS)]);
    if (code !== undefined) {
      process.stdout.write(readSince(address.log, 0).text + ENDED);
      fs.rmSync(address.log, { force: true });
      return code;
    }
  }
}

export async function sendStep(address: StepAddress, action: StepAction): Promise<number> {
  const answer = await ask(await loadWire(), address.socket, { action });
  if (answer === 'absent') throw new Error('no run in this directory can be controlled with e2e run --step: start one with e2e run <files> --step, or wait until a test is paused at screen.pause()');
  if (answer === 'closed') throw new Error('the run was killed before it answered; start it again');
  process.stdout.write(answer.text);
  return answer.exitCode;
}

function claim(server: net.Server, address: StepAddress, busyMessage: string): Promise<void> {
  return claimSocket(server, address, {
    busy: busyMessage,
    staleLock: (lock) => `${lock} was left by a run killed while it took control of this directory; remove it and run again`,
  });
}

function answerWaiting(waiting: Map<net.Socket, string>, reply: StepReply, sent: Promise<unknown>[]): void {
  for (const [client, note] of waiting) {
    sent.push(new Promise((resolve) => client.once('close', resolve)));
    client.end(`${JSON.stringify({ text: note + reply.text, exitCode: reply.exitCode } satisfies StepReply)}\n`);
  }
  waiting.clear();
}

type AttachmentSocketOptions = {
  readonly wire: Wire;
  readonly attach: () => StepHoldContext['attach'] | undefined;
  readonly onError: (cause: unknown) => void;
};

type CommandServerOptions = AttachmentSocketOptions & {
  readonly version: string;
  readonly step: (client: net.Socket, request: StepRequest) => void;
};

function attachmentConnection(client: net.Socket, options: AttachmentSocketOptions) {
  const connection = new AbortController();
  const calls = new Map<string, AbortController>();
  let attachRequested = false;
  let attachment: HeldTestAttachment | undefined;
  let detachRequested = false;

  const write = (reply: AttachReply): void => {
    if (!client.destroyed && !client.writableEnded) {
      client.write(`${JSON.stringify(reply)}\n`);
    }
  };

  const closeWithReply = (reply: AttachReply): void => {
    if (client.destroyed || client.writableEnded) {
      return;
    }

    client.end(`${JSON.stringify(reply)}\n`);
    client.destroySoon();
  };

  const onAttachmentEnd = (): void => {
    if (attachment === undefined || detachRequested) {
      return;
    }

    detachRequested = true;
    write({
      type: 'ended',
      reason: errorMessage(attachment.signal.reason),
    });
    void attachment.detach().then(
      (text) => closeWithReply({ type: 'recording', text }),
      (cause: unknown) => {
        const { category, code, message } = classifyError(cause);

        closeWithReply({ type: 'error', category, code, message });
      },
    );
  };

  client.once('close', () => {
    connection.abort();
    attachment?.signal.removeEventListener('abort', onAttachmentEnd);

    if (!detachRequested) {
      void attachment?.detach().catch(options.onError);
    }
  });

  const requireAttachment = (): HeldTestAttachment => {
    if (attachment === undefined || detachRequested) {
      throw new ConfigurationError('NO_SESSION', "this connection doesn't have an open attachment");
    }

    return attachment;
  };

  const dispatch = async (request: AttachRequest): Promise<void> => {
    let requestIdToClear: string | undefined;

    try {
      switch (request.type) {
        case 'attach': {
          if (attachRequested) {
            throw new ConfigurationError('INVALID_ARGUMENT', 'this connection already requested an attachment');
          }

          attachRequested = true;
          const attach = options.attach();

          if (attach === undefined) {
            throw new ConfigurationError('NO_SESSION', options.wire.NO_HELD_TEST);
          }

          const opened = await attach(request.id, request.gateway, connection.signal, request.sessionId);

          if (connection.signal.aborted || client.writableEnded) {
            await opened.detach();
            return;
          }

          attachment = opened;

          if (opened.signal.aborted) {
            onAttachmentEnd();
            return;
          }

          opened.signal.addEventListener('abort', onAttachmentEnd, { once: true });
          write({ type: 'opening', opening: opened.opening });
          return;
        }

        case 'detach': {
          if (detachRequested && attachment?.signal.aborted === true) {
            return;
          }

          const attached = requireAttachment();
          detachRequested = true;

          const recording = await attached.detach();
          closeWithReply({ type: 'detached', recording });
          return;
        }

        case 'cancel':
          calls.get(request.requestId)?.abort();
          return;

        case 'detail': {
          const attached = requireAttachment();
          const { requestId, name } = request;

          requestIdToClear = requestId;
          const { text, tool } = await attached.detail(name);
          write({ type: 'detail', requestId, text, tool });

          return;
        }

        case 'call': {
          const attached = requireAttachment();
          const { requestId, name, args } = request;
          const cancel = new AbortController();

          requestIdToClear = requestId;
          calls.set(requestId, cancel);
          const { tool, errorCode, errorCategory, ...result } = await attached.call(name, args, cancel.signal);
          write({
            type: 'result',
            requestId,
            result,
            ...(tool === undefined ? {} : { tool }),
            ...(errorCode === undefined ? {} : { errorCode }),
            ...(errorCategory === undefined ? {} : { errorCategory }),
          });

          return;
        }
      }
    } catch (cause) {
      const { category, code, message } = classifyError(cause);

      if (request.type === 'call' || request.type === 'detail') {
        write({
          type: 'error',
          requestId: request.requestId,
          category,
          code,
          message,
        });
      } else {
        closeWithReply({ type: 'error', category, code, message });
      }
    } finally {
      if (requestIdToClear !== undefined) {
        calls.delete(requestIdToClear);
      }
    }
  };

  return {
    closeWithReply,
    read: (line: string): boolean => {
      if (client.writableEnded) {
        return false;
      }

      const request = parseLine(line, options.wire.AttachRequest);

      if (request === undefined) {
        client.destroy();
        return false;
      }

      void dispatch(request);
      return !client.writableEnded;
    },
  };
}

function attachmentError(
  hello: z.infer<Wire['AttachHello']>,
  options: CommandServerOptions,
  runEnded: boolean,
): Extract<AttachReply, { type: 'error' }> | undefined {
  if (hello.protocol !== options.wire.ATTACH_PROTOCOL) {
    return {
      type: 'error',
      category: 'configuration',
      code: 'UNSUPPORTED_CAPABILITY',
      message: 'attachment protocol mismatch between ' +
        `the session client (e2e ${hello.version}) and e2e run (e2e ${options.version}). ` +
        'Run the same e2e version for both.',
    };
  }
  if (runEnded) {
    return {
      type: 'error',
      category: 'configuration',
      code: 'NO_SESSION',
      message: options.wire.NO_HELD_TEST,
    };
  }
  return undefined;
}

function commandServer(options: CommandServerOptions) {
  const connections = new Map<net.Socket, ReturnType<typeof attachmentConnection>['closeWithReply']>();
  let runEnded = false;

  const server = net.createServer((client) => {
    client.on('error', () => undefined);
    let receive: ((line: string) => boolean) | undefined;

    readSocketLines(client, (line) => {
      if (receive !== undefined) {
        return receive(line);
      }

      const hello = parseLine(line, options.wire.AttachHello);

      if (hello !== undefined) {
        const error = attachmentError(hello, options, runEnded);
        if (error !== undefined) {
          client.end(`${JSON.stringify(error)}\n`);
          client.destroySoon();
          return false;
        }

        const connection = attachmentConnection(client, options);
        connections.set(client, connection.closeWithReply);
        client.once('close', () => connections.delete(client));

        const reply = {
          type: 'hello',
          protocol: options.wire.ATTACH_PROTOCOL,
          version: options.version,
        } satisfies AttachReply;

        client.write(`${JSON.stringify(reply)}\n`);
        receive = connection.read;
        return true;
      }

      const request = parseLine(line, options.wire.StepRequest);

      if (request === undefined) {
        client.destroy();
      } else {
        options.step(client, request);
      }

      return false;
    });
  });

  return {
    server,
    endAttachments(sent: Promise<unknown>[]): void {
      runEnded = true;

      for (const [client, closeWithReply] of connections) {
        if (client.destroyed || client.writableEnded) {
          continue;
        }

        sent.push(new Promise((resolve) => client.once('close', resolve)));
        closeWithReply({ type: 'ended', reason: 'the run ended' });
      }
    },
  };
}

export async function serveSteps(options: RunOptions, version: string, signals: SignalLadder, address: StepAddress): Promise<RunOutcome> {
  const [{ run }, { StepGate }, { printsAtEnd, stepOutcome }, { stepLine, stepPromptText }, wire] = await Promise.all([
    import('../run/runner.ts'),
    import('./step.ts'),
    import('../report/list-model.ts'),
    import('../report/list-steps.ts'),
    loadWire(),
  ]);
  let unseen: UnseenPrompt | undefined;
  let stopping = false;
  let ended: StepReply | undefined;
  let printed = 0;
  let answered = false;
  let held = false;
  const waiting = new Map<net.Socket, string>();
  const sent: Promise<unknown>[] = [];
  let joining: NodeJS.Timeout | undefined;
  let idle: NodeJS.Timeout | undefined;
  let endSent: (() => void) | undefined;

  const stop = (): void => {
    stopping = true;
    signals.escalate();
  };
  const gate = new StepGate(stop, { keyboard: false });
  const send = (reply: StepReply): void => {
    answered = true;
    const since = readSince(address.log, printed);
    printed = since.offset;
    answerWaiting(waiting, { text: since.text + reply.text, exitCode: reply.exitCode }, sent);
  };
  const answer = async (): Promise<void> => {
    if (waiting.size === 0) {
      return;
    }

    if (ended !== undefined) {
      send(ended);
      endSent?.();
      return;
    }

    const shown = unseen;

    if (shown === undefined || stopping) {
      return;
    }

    const screen = await shown.readScreen();

    if (unseen !== shown || ended !== undefined || stopping || waiting.size === 0) {
      return;
    }

    unseen = undefined;
    send({ text: stepPromptText(shown.prompt, screen), exitCode: 0 });
  };
  const answerSoon = (): void => {
    clearTimeout(joining);
    joining = setTimeout(() => void answer(), JOIN_MS);
  };
  const apply = (action: StepAction, starting: boolean): string => {
    if (ended !== undefined) return action === 'stop' || starting ? '' : `e2e run --step ${action} was not applied: the run had ended.\n`;
    if (action === 'stop') stop();
    else if (starting) return '';
    else if (unseen !== undefined) return `e2e run --step ${action} was not applied: the step below was held while no command waited, so it shows first.\n`;
    else if (!held) return `e2e run --step ${action} was not applied: it came while a step ran, so it waited for the next held step or the end; send it again to apply it.\n`;
    else gate.press(action === 'next' ? 'continue' : 'rest', { guard: false });
    return '';
  };
  const restartIdle = (): void => {
    clearTimeout(idle);
    if (held) idle = setTimeout(stop, IDLE_STOP_MS);
  };
  const handle = (client: net.Socket, { action, log }: StepRequest): void => {
    if (log !== undefined && log !== address.log) {
      client.destroy();
      return;
    }
    waiting.set(client, apply(action, log !== undefined));
    restartIdle();
    client.on('close', () => waiting.delete(client));
    answerSoon();
  };

  let attach: StepHoldContext['attach'] | undefined;
  const { server, endAttachments } = commandServer({
    wire,
    version,
    step: handle,
    attach: () => attach,
    onError: (cause) => process.stderr.write(`closing an attachment failed: ${codedMessage(cause)}\n`),
  });
  await claim(server, address, ALREADY_GOING);

  const beforeStep: BeforeStep = (step, context) => {
    attach = context.attach;
    return gate.beforeStep(step, {
      ...context,
      show: (shown) => {
        context.show(shown);
        unseen = shown === undefined ? undefined : { prompt: shown, readScreen: context.readScreen };
        held = shown !== undefined;
        restartIdle();
        answerSoon();
      },
    });
  };
  const plain = picocolors.createColors(false);
  const print = (line: string): void => writeTerminal('stdout', `${line}\n`);
  const onEvent: RunEventSink = (event) => {
    if (event.type === 'step' && event.progress.phase === 'end' && !printsAtEnd(event.progress.kind)) {
      const { api, label, kind, error, identity } = event.progress;
      print(stepLine(plain, { api, label, kind, actor: identity?.actor, outcome: stepOutcome(event.progress) }));
      if (error !== undefined) print(bounded(`${error.code}: ${error.message}`).replace(/^/gm, '  '));
    }
    return options.onEvent?.(event);
  };
  try {
    const outcome = await run({ ...options, hold: { ask: beforeStep, steps: true }, onEvent });
    ended = { text: ENDED, exitCode: outcome.exitCode };
    return outcome;
  } catch (cause) {
    ended = { text: `error: ${codedMessage(cause)}\n${ENDED}`, exitCode: exitCodeForCategory(classifyError(cause).category) };
    throw cause;
  } finally {
    clearTimeout(joining);
    clearTimeout(idle);
    endAttachments(sent);
    const sending = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, IDLE_STOP_MS);
      endSent = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    void answer();
    await sending;
    server.close();
    if (answered) fs.rmSync(address.log, { force: true });
    await Promise.race([Promise.all(sent), sleep(FLUSH_MS, undefined, { ref: false })]);
  }
}

export async function servePauses(
  options: RunOptions & { readonly processOutput: RunnerOutput },
  version: string,
  stop: () => void,
  stdin: NodeJS.ReadStream | undefined,
  keys?: Pick<Keyboard<unknown>, 'pause' | 'resume'>,
  { holdSteps: steps = false, interrupt = stop }: PauseKeyboardOptions = {},
): Promise<RunOutcome> {
  const [{ run }, { StepGate }, { StepKeyboard }, { stepPromptText }] = await Promise.all([
    import('../run/runner.ts'),
    import('./step.ts'),
    import('./step-viewer.ts'),
    import('../report/list-steps.ts'),
  ]);
  let shown: HeldStep | undefined;
  const waiting = new Map<net.Socket, string>();
  const sent: Promise<unknown>[] = [];
  let idle: NodeJS.Timeout | undefined;
  let claimed: Promise<void> | undefined;
  let ended: StepReply | undefined;
  let keyboard: StepKeyboard | undefined;

  const stream = (): OutputStream | undefined => {
    if (process.stderr.isTTY === true) return 'stderr';
    return process.stdout.isTTY === true && !options.processOutput.stdoutReserved ? 'stdout' : undefined;
  };
  const gate = new StepGate(stop, { holdSteps: steps, viewer: () => stdin !== undefined && stream() !== undefined, keyboard: stdin !== undefined });
  const print = (line: string): void => options.processOutput.printLine(line);
  const restartIdle = (): void => {
    clearTimeout(idle);

    if (stdin === undefined && shown !== undefined) {
      idle = setTimeout(stop, IDLE_STOP_MS);
    }
  };
  let attach: StepHoldContext['attach'] | undefined;
  let control: ReturnType<typeof commandServer> | undefined;
  const serve = (wire: Wire) => commandServer({
    wire,
    version,
    attach: () => attach,
    onError: (cause) => print(`closing an attachment failed: ${codedMessage(cause)}`),
    step: (client, { action, log }) => {
      if (log !== undefined) {
        client.destroy();
        return;
      }
      if (ended !== undefined) {
        client.end(`${JSON.stringify(ended)}\n`);
        return;
      }
      client.on('close', () => waiting.delete(client));
      if (action === 'stop') {
        waiting.set(client, '');
        stop();
      } else if (shown === undefined) {
        waiting.set(
          client,
          `e2e run --step ${action} was not applied: it came before the next pause, so it waited for that pause or the end; send it again to apply it.\n`,
        );
      } else {
        waiting.set(client, '');
        const key = action === 'next' ? 'continue' : 'rest';

        keyboard?.closeViewer();
        gate.press(key, { guard: false });
      }
    },
  });

  const closeKeyboard = (): void => {
    if (keyboard === undefined) {
      return;
    }

    keyboard.close();
    keyboard = undefined;
    keys?.resume();
  };

  const openKeyboard = (): void => {
    if (stdin === undefined || keyboard !== undefined) {
      return;
    }

    keys?.pause({ interrupt: false });
    keyboard = new StepKeyboard(stdin, gate, options.processOutput, { stream, holdSteps: steps, interrupt });
    keyboard.listen();
  };

  if (steps) {
    openKeyboard();
  }

  const show = (prompt: StepPrompt | undefined, context: StepHoldContext): void => {
    if (stdin !== undefined) {
      if (prompt === undefined && !steps) {
        closeKeyboard();
      } else if (prompt !== undefined) {
        openKeyboard();
      }
    }

    context.show(prompt);

    const first = prompt?.steps[0].step;

    if (first === shown) {
      return;
    }

    shown = first;
    restartIdle();

    if (prompt === undefined || options.interruptSignal?.aborted === true) {
      return;
    }

    if (stdin !== undefined && waiting.size === 0) {
      return;
    }

    void context.readScreen().then((screen) => {
      if (shown !== first || options.interruptSignal?.aborted === true) {
        return;
      }

      const text = stepPromptText(prompt, screen);

      if (stdin === undefined) {
        print(text.trimEnd());
      }

      answerWaiting(waiting, { text, exitCode: 0 }, sent);
    });
  };
  const onPause: BeforeStep = async (step, context) => {
    attach = context.attach;
    claimed ??= loadWire()
      .then((wire) => {
        control = serve(wire);
        return claim(control.server, stepAddress(options.cwd ?? process.cwd()), ALREADY_GOING_AT_PAUSE);
      })
      .catch((cause: unknown) => {
        if (stdin === undefined) {
          claimed = undefined;
          throw cause;
        }
        if (errorMessage(cause) === ALREADY_GOING_AT_PAUSE) {
          print('Another run in this directory is controlled with e2e run --step commands, so use the keys for this run.');
          return;
        }

        print(codedMessage(cause));
        print('Only the keys work for this run.');
      });
    await claimed;
    return gate.beforeStep(step, { ...context, show: (prompt) => show(prompt, context) });
  };
  const end = async (reply: StepReply): Promise<void> => {
    clearTimeout(idle);
    closeKeyboard();
    await Promise.allSettled([claimed]);
    control?.endAttachments(sent);
    control?.server.close();
    ended = reply;
    answerWaiting(waiting, reply, sent);
    await Promise.race([Promise.all(sent), sleep(FLUSH_MS, undefined, { ref: false })]);
  };

  let outcome: RunOutcome;
  try {
    outcome = await run({ ...options, hold: { ask: onPause, steps, ...(stdin === undefined ? {} : { keyboard: true }) } });
  } catch (cause) {
    await end({ text: `error: ${codedMessage(cause)}\n${RUN_ENDED}`, exitCode: exitCodeForCategory(classifyError(cause).category) });
    throw cause;
  }
  await end({ text: RUN_ENDED, exitCode: outcome.exitCode });
  return outcome;
}
