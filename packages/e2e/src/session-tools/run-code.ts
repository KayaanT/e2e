import { Script } from 'node:vm';
import type { ToolExecutionOptions, ToolSet } from 'ai';
import { z } from 'zod';
import type { StepExecutorContext } from '@e2e-dev/core/lib/agent/executor';
import type { ScreenPresenter } from '@e2e-dev/core/lib/agent/screen-update';
import { asEngineError, classifyError, codedMessage, isE2EError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { cancelledError, withAbort } from '@e2e-dev/core/lib/internal/time';
import { contextMembers } from './engine-context.ts';
import type { AutomationSession } from '@e2e-dev/core/lib/run/automation-session';
import { createRequest } from '../run/request.ts';
import { credentialIn, secrets } from '@e2e-dev/core/lib/secrets';
import type { Credentials } from '@e2e-dev/core/lib/types';
import { outsideAttempt } from '../expect/attempt.ts';
import { SoftFailures } from '../expect/soft.ts';
import { expect } from '../expect/index.ts';
import { KeptFailure, Recorder, type Drafted, type Outcome } from './code-recorder.ts';
import { asRunCodeCall, queueRunCodeMicrotask } from './code-strays.ts';
import { sessionHints, type SessionGateway } from './surface.ts';

const RUN_CODE_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 120_000;
const PROGRAM_TIMEOUT_MS = 300_000;
const PROGRAM_DEADLINE_MARGIN_MS = 1_000;
const FILENAME = 'run_code';

type RunCodeAttempt = Pick<AutomationSession, 'agentRuntime' | 'budget' | 'session' | 'signal'> & {
  readonly client: Pick<AutomationSession['client'], 'app' | 'services' | 'screen'> & {
    readonly context?: object;
  };
};

export interface RunCodeSession {
  readonly attempt: (signal: AbortSignal | undefined) => RunCodeAttempt;
  readonly outsideAttempt?: boolean | undefined;
}

interface RunCodeOptions extends RunCodeSession {
  readonly gateway?: SessionGateway | undefined;
  readonly context: Pick<StepExecutorContext, 'observe'>;
  readonly screen: Pick<ScreenPresenter, 'update'>;
  readonly record?: ((drafted: readonly Drafted[]) => void) | undefined;
  readonly onFailed?: ((code: string, cause: unknown) => void) | undefined;
}

interface RunCodeArgs {
  readonly code: string;
  readonly timeout?: number | undefined;
}

interface RunCodeResult {
  readonly text: string;
  readonly failed: boolean;
}

interface Ended {
  readonly value: unknown;
  readonly error: { readonly code: string | undefined; readonly message: string } | undefined;
  readonly logs: readonly string[];
  readonly notes: readonly string[];
}

export function runCodeApi(session: RunCodeSession, gateway: SessionGateway = 'mcp'): readonly string[] {
  const hints = sessionHints(gateway);
  let context: object | undefined;
  let members: readonly string[] = [];
  let screen: readonly string[] = [];
  try {
    const attempt = session.attempt(undefined);
    context = attempt.client.context;
    members = contextMembers(context);
    screen = Object.entries(Object.getOwnPropertyDescriptors(attempt.client.screen))
      .filter(([name]) => (name !== 'navigate' && name !== 'back') || attempt.session.verbs.has(name))
      .map(([name, descriptor]) => SCREEN_HINTS.get(name) ?? (typeof descriptor.value === 'function' ? `${name}()` : name));
  } catch {
  }
  const windows = ['screens', 'waitForScreen', 'newScreen'].filter((name) => context !== undefined && name in context).map((name) => `${name}()`);
  const core = ['platform', 'metadata', 'app', 'screen', 'storage', ...windows].join(', ');
  return [
    'These are the objects an e2e test body gets; there is no page.',
    ...(screen.length === 0 ? [] : [`screen: ${screen.join(', ')}. The getBy* queries return locators.`]),
    ...RUN_CODE_API,
    `Secrets: fill(credentials.user('name').password) and fill(secrets.get('name')) fill a configured value; credentials.user('name').username is the username. The names are the ones ${hints.openName} lists.`,
    `context: a test body's context: ${core}${members.length === 0 ? '' : `; what the engine adds: ${members.join(', ')}`}.`,
  ];
}

const SCREEN_HINTS = new Map([
  ['getByRole', 'getByRole(role, name?)'],
  ['getByLabel', 'getByLabel(text)'],
  ['getByText', 'getByText(text)'],
  ['getByPlaceholder', 'getByPlaceholder(text)'],
  ['getByTestId', 'getByTestId(id)'],
  ['getByDisplayValue', 'getByDisplayValue(value)'],
  ['scrollUntilVisible', 'scrollUntilVisible(locator)'],
  ['scrollTo', "scrollTo('bottom')"],
  ['swipe', "swipe({ direction: 'down' })"],
  ['tapAt', 'tapAt({ x, y })'],
  ['keyboard', 'keyboard.type(text), keyboard.press(key)'],
  ['screenshot', 'screenshot(label?)'],
  ['startRecording', 'startRecording(options?)'],
  ['navigate', 'navigate(url)'],
  ['waitForURL', 'waitForURL(url)'],
]);

const RUN_CODE_API: readonly string[] = [
  "locator: the same getBy* queries, filter({ has: locator }), or(locator), first(), last(), nth(i); actions tap(), click(), doubleTap(), longPress(), fill(text), pressSequentially(text), clear(), press(key), check(), uncheck(), selectOption(value), hover(), dragTo(locator), scrollIntoView(), swipe({ direction: 'down' }), scrollUntilVisible(locator), scrollTo('bottom'), waitFor(), screenshot(label?); reads textContent(), allTextContents(), count(), inputValue(), getAttribute(name), isVisible(), isHidden(), isEnabled(), isDisabled(), isChecked(), boundingBox().",
  'expect(locator): toBeVisible, toBeHidden, toBeEnabled, toBeDisabled, toBeEditable, toBeChecked, toHaveText, toContainText, toHaveValue, toHaveAttribute, toHaveClass, toHaveCount, toHaveAccessibleName, toHaveRole, with .not. expect(screen): toHaveTitle on windows and toHaveURL on browsers. expect(value): toBe, toEqual, toContain, toMatch, toHaveLength, toBeGreaterThan, toBeLessThan, toBeTruthy.',
  'app: open(), open({ restart: true }), close(); logs and errors, where the engine reports them: await app.logs.snapshot() and await app.errors.snapshot() return what the app wrote to its console and the errors it did not catch so far. context: storage.get(), storage.set(blob), storage.clear(); the last two leave the app closed until app.open().',
  "request: get, post, put, patch, delete, head(url, options?) and fetch(url, { method }) send an HTTP call from this process, a path against the app URL, with headers, params, json, body, timeout, redirect, signal and Fetch options. A stream body requires duplex: 'half'. It sends no cookie of the browser's. It returns a Fetch Response at headers unless you set integrity. Read the body once or clone it before reading. Example: const created = await request.post('/api/orders', { json: { sku: 'A1' } }); expect(created).toBeOK(); return await created.json(). The actionTimeout or timeout option bounds the wait for headers and any integrity check.",
  "services: the config's services by name, the same as the services fixture. Their functions are async, so await them: await services.email.sent().",
];

function scopeNames(): string {
  return [...BUILT_IN, 'context'].join(', ') + ', and console';
}

export function runCodeTool(options: RunCodeOptions): ToolSet[string] {
  let handles = 0;
  const nextHandle = (): number => ++handles;
  return {
    description: [
      `Run JavaScript against the live session: the body of an async function with ${scopeNames()} in scope, the objects a test body gets.`,
      "await screen.getByLabel('Email').fill('ada@example.com'); await expect(screen.getByRole('status')).toHaveText('Saved');",
      'It is ordinary JavaScript in Node, so variables, loops, conditionals, try/catch, functions, and await import() of a Node built-in or a file by its absolute path work. Read values, compute on them, and act on what you find in one call:',
      "const rows = screen.getByRole('listitem'); const prices = (await rows.allTextContents()).map((text) => Number(text.match(/\\$([\\d.]+)/)[1])); return { prices, sorted: prices.every((price, i) => i === 0 || prices[i - 1] <= price) };",
      'return a JSON value to get it back; console.log lines come back too. The result lists each test line the code ran, then what changed on screen.',
      ...runCodeApi(options, options.gateway),
      `Actions, matchers, and navigations wait like a test: on screen each waits timeout ms by default, and a timeout in a line's own options replaces it, so a loop rarely needs a sleep. Without timeout each waits ${String(RUN_CODE_TIMEOUT_MS)} ms, or the config's timeout when that is shorter.`,
      'A line that fails throws the error a test gets, whose code is the runner code (LOCATOR_NOT_FOUND, ASSERTION_FAILED, ...); uncaught, it stops the code and the app stays where it is. Await each line: a failure nothing awaited fails the call.',
      "Lines that pass, except reads, join test_lines' draft in the order they ran. A read of a request response's body joins it too, unless the code read it in chunks, with getReader() or for await: the draft then says where to restore that loop.",
      'The result shows <secret:name> where a configured secret value is.',
    ].join(' '),
    inputSchema: z.object({
      code: z.string().min(1).describe(`JavaScript: the body of an async function; ${scopeNames()} are in scope`),
      timeout: z
        .number()
        .int()
        .min(1)
        .max(MAX_TIMEOUT_MS)
        .optional()
        .describe(`How long each action, matcher, or navigation on screen waits by default, in milliseconds; ${String(RUN_CODE_TIMEOUT_MS)}, or the config's timeout when shorter, without it`),
    }).strict(),
    execute: (args: RunCodeArgs, call: ToolExecutionOptions<unknown>) => runCode(options, args, call.abortSignal, nextHandle),
    toModelOutput: ({ output }: { readonly output: RunCodeResult }) => ({ type: output.failed ? ('error-text' as const) : ('text' as const), value: output.text }),
  };
}

async function runCode(options: RunCodeOptions, args: RunCodeArgs, signal: AbortSignal | undefined, nextHandle: () => number): Promise<RunCodeResult> {
  const attempt = options.attempt(signal);
  const redact = attempt.agentRuntime.redact;
  const usernames = new Map([...attempt.agentRuntime.config.credentials].map(([name, credential]) => [credential.username, `credentials.user('${name.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}').username`]));
  const recorder = new Recorder(redact, nextHandle, (text) => usernames.get(text));
  const logs: string[] = [];
  const stray: { readonly cause: unknown }[] = [];
  const soft = new SoftFailures();
  const plain = (value: unknown): unknown => redacted(value, redact, (item) => recorder.textOf(item));
  const stop = new AbortController();
  const cut = signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]);
  const scope = { ...objects(attempt, recorder, soft, cut), console: logging(logs, plain), queueMicrotask: queueRunCodeMicrotask };
  let strayed = (_cause: unknown): void => undefined;
  const firstStray = new Promise<never>((_, reject) => void (strayed = reject));
  firstStray.catch(() => undefined);
  let value: unknown;
  let thrown: { readonly cause: unknown } | undefined;
  let end = (): void => undefined;
  let draining: ReturnType<Recorder['end']> | undefined;
  const drain = (): ReturnType<Recorder['end']> =>
    (draining ??= new Promise((resolve) => setImmediate(resolve)).then(() => recorder.end(cut)));
  const deadline = setTimeout(() => stop.abort(new TestError('ACTION_FAILED', `run_code: the code did not finish within ${String(PROGRAM_TIMEOUT_MS)} ms`)), PROGRAM_TIMEOUT_MS);
  const { engine, config } = attempt.agentRuntime;
  const wait = (configured: number): number => args.timeout ?? Math.min(configured, RUN_CODE_TIMEOUT_MS);
  const restore = engine.setDefaultTimeouts({ action: wait(config.actionTimeout), assertion: wait(config.assertionTimeout), navigation: wait(config.timeout) });
  try {
    const body = compile(args.code, Object.keys(scope));
    const run = (): Promise<unknown> => {
      const call = asRunCodeCall(
        (cause) => {
          stray.push({ cause });
          strayed(cause);
        },
        () => (options.outsideAttempt === true ? outsideAttempt(() => body(scope)) : body(scope)),
      );
      end = call.end;
      return Promise.race([call.result, firstStray]);
    };
    await attempt.budget.capped(
      PROGRAM_TIMEOUT_MS + PROGRAM_DEADLINE_MARGIN_MS,
      async () => {
        try {
          value = await withAbort(run, cut, cancelledError);
        } catch (cause) {
          thrown = { cause };
          if (stray.length > 0 && stray[0]?.cause === cause) stop.abort();
        }
        if (!cut.aborted) await withAbort(drain, cut, cancelledError);
      },
      cut,
    );
  } catch (cause) {
    thrown ??= { cause };
  } finally {
    restore();
  }
  const { unawaited, lost } = await drain();
  clearTimeout(deadline);
  end();
  const notes = unawaited === 0 ? [] : [`Note: ${String(unawaited)} call(s) on the app were not awaited when the code ended. Lines without await start together and do not run in order; await each one.`];
  const softFailure = soft.close(redact);
  const failure = thrown ?? lost ?? stray[0] ?? (softFailure === undefined ? undefined : { cause: softFailure });
  const ended: Ended = { value: failure === undefined ? plain(value) : undefined, error: failure === undefined ? undefined : describe(failure.cause, Object.keys(scope)), logs, notes };
  const { outcomes } = recorder;
  if (ended.error !== undefined) options.onFailed?.(ended.error.code ?? 'ERROR', failure?.cause);
  options.record?.(recorder.drafted);
  let screen: string;
  try {
    screen = options.screen.update(await options.context.observe(), { expectChange: false });
  } catch (cause) {
    screen = `Observing the screen afterwards failed: ${codedMessage(cause)}`;
  }
  return { text: redact(render(ended, outcomes, screen, redact)), failed: ended.error !== undefined };
}

function objects(attempt: RunCodeAttempt, recorder: Recorder, soft: SoftFailures, cut: AbortSignal): Record<string, unknown> {
  const { app, config, steps } = attempt.agentRuntime;
  const credentials: Credentials = { user: (name) => credentialIn(config, name) };
  const softly = (actual: unknown, message?: string): unknown => softened(Reflect.apply(expect, undefined, [actual, message]) as object, soft);

  const real: Record<string, unknown> = {
    screen: attempt.client.screen,
    app: attempt.client.app,
    request: createRequest({
      environment: { steps, target: { app }, budget: attempt.budget },
      lifetime: AbortSignal.any([attempt.signal, cut]),
      actionTimeout: () => config.actionTimeout,
    }),
    expect: Object.assign((actual: unknown, message?: string): unknown => Reflect.apply(expect, undefined, [actual, message]), expect, { soft: softly }),
    credentials,
    secrets,
    services: attempt.client.services,
  };

  if (attempt.client.context !== undefined) real['context'] = attempt.client.context;

  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => {
      if ((typeof value === 'object' || typeof value === 'function') && value !== null) {
        const reads = BUILT_IN.some((own) => own === name) && name !== 'app' && name !== 'services';

        return [name, recorder.wrap(value, name, reads)];
      }

      return [name, value];
    }),
  );
}

function softened<E extends object>(expectation: E, soft: SoftFailures): E {
  return new Proxy(expectation, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (key === 'not' && typeof value === 'object' && value !== null) return softened(value, soft);
      if (typeof value !== 'function') return value;
      const keep = (cause: unknown): KeptFailure => {
        const error = classifyError(cause);
        if (error.code !== 'ASSERTION_FAILED' || !soft.keep(error)) throw cause;
        return new KeptFailure(cause);
      };
      return (...args: unknown[]): unknown => {
        let result: unknown;
        try {
          result = Reflect.apply(value, target, args);
        } catch (cause) {
          keep(cause);
          return undefined;
        }
        return result instanceof Promise ? result.catch(keep) : result;
      };
    },
  });
}

const BUILT_IN = ['screen', 'app', 'request', 'expect', 'credentials', 'secrets', 'services'] as const;

const AsyncFunction = (async () => undefined).constructor as new (...parameters: string[]) => (scope: Record<string, unknown>) => Promise<unknown>;
const HEAD_LINES = 3;

function compile(code: string, names: readonly string[]): (scope: Record<string, unknown>) => Promise<unknown> {
  const inner = names.filter((name) => name !== 'request');
  const head = `'use strict'; const { request } = __scope; return (async (__scope) => { const { ${inner.join(', ')} } = __scope;`;
  const body = `${head}\n${code}\n})(__scope);`;
  try {
    return new AsyncFunction('__scope', body);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    const declared = /^Identifier '(.+)' has already been declared$/.exec(cause.message)?.[1];
    const hint = declared !== undefined && inner.includes(declared) ? `; ${declared} is in scope already, so pick another name` : '';
    throw new TestError('INVALID_ARGUMENT', `run_code: the code does not parse${syntaxLine(`async (__scope) => { ${body}\n}`)}: ${cause.message}${hint}`);
  }
}

function syntaxLine(source: string): string {
  try {
    Reflect.construct(Script, [source, { filename: FILENAME, lineOffset: -1 }]);
    return '';
  } catch (cause) {
    const line = cause instanceof Error ? new RegExp(`^${FILENAME}:(\\d+)`).exec(cause.stack ?? '')?.[1] : undefined;
    return line === undefined ? '' : ` at line ${line}`;
  }
}

function logging(logs: string[], plain: (value: unknown) => unknown): Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'> {
  const log = (...values: unknown[]): void => void logs.push(values.map((value) => (typeof value === 'string' ? value : show(plain(value)))).join(' '));
  return { log, info: log, debug: log, warn: log, error: log };
}

function describe(cause: unknown, names: readonly string[]): NonNullable<Ended['error']> {
  if (isE2EError(cause) || asEngineError(cause) !== undefined) {
    const { code, message } = classifyError(cause);
    return { code, message };
  }
  if (!(cause instanceof Error)) return { code: undefined, message: typeof cause === 'string' ? cause : show(cause) };
  const frame = /<anonymous>:(\d+):(\d+)/.exec(cause.stack ?? '');
  const where = frame === null ? '' : ` (line ${String(Number(frame[1]) - HEAD_LINES)}:${frame[2]!})`;
  const has = cause instanceof ReferenceError ? `; the code has ${names.join(', ')}, and Node's globals` : '';
  return { code: undefined, message: `${cause.name}: ${cause.message}${where}${has}` };
}

function redacted(value: unknown, redact: (text: string) => string, textOf: (value: unknown) => string | undefined = () => undefined, depth = 0): unknown {
  if (typeof value === 'string') return redact(value);
  if (typeof value === 'bigint') return redact(String(value));
  if (value instanceof Error) return redact(isE2EError(value) ? codedMessage(value) : `${value.name}: ${value.message}`);
  const text = textOf(value);
  if (text !== undefined) return redact(text);
  if (typeof value !== 'object' || value === null || depth > 50) return value;
  if (Array.isArray(value)) return value.map((item) => redacted(item, redact, textOf, depth + 1));
  const prototype: unknown = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redacted(item, redact, textOf, depth + 1)]));
}

const MAX_LINES_SHOWN = 30;
const SHOWN_EACH_END = 10;
const MAX_VALUE_SHOWN = 200;

function render(result: Ended, outcomes: readonly Outcome[], screen: string, redact: (text: string) => string): string {
  const lines: string[] = [];
  if (result.error !== undefined) {
    const { code, message } = result.error;
    lines.push(`Failed: ${code === undefined || message.startsWith(code) ? message : `${code}: ${message}`}`, 'The app is where the lines that ran left it; a line listed as failed may have acted before it failed.');
  } else {
    lines.push(result.value === undefined ? 'Ran; the code returned nothing.' : `Returned: ${show(result.value)}`);
  }
  const quoted = (text: string): string => indent(redact(text));
  if (result.logs.length > 0) lines.push('console:', quoted(result.logs.join('\n')));
  lines.push(...result.notes);
  const spoke = result.value !== undefined || result.logs.length > 0;
  const listed = spoke ? outcomes.filter((outcome) => 'error' in outcome || !outcome.read) : outcomes;
  const reads = outcomes.length - listed.length;
  if (outcomes.length > 0) {
    const failed = outcomes.filter((outcome) => 'error' in outcome).length;
    const counts = [...(failed === 0 ? [] : [`${String(failed)} failed`]), ...(reads === 0 ? [] : [`${String(reads)} ${reads === 1 ? 'read' : 'reads'} not listed`])];
    lines.push(`Test lines: ${String(outcomes.length)}${counts.map((count) => `, ${count}`).join('')}.`);
    const numbered = listed.map((outcome, index) => ({ outcome, index }));
    const shown = numbered.length <= MAX_LINES_SHOWN ? numbered : [...numbered.slice(0, SHOWN_EACH_END), ...numbered.slice(-SHOWN_EACH_END)];
    let previous = -1;
    for (const { outcome, index } of shown) {
      if (index !== previous + 1) lines.push(`   ... ${String(index - previous - 1)} more ...`);
      previous = index;
      const number = `${String(index + 1)}.`;
      if ('error' in outcome) {
        lines.push(`${number} failed: ${outcome.source}`, quoted(`${outcome.error.code}: ${outcome.error.message}`));
      } else {
        const value = redacted(outcome.value, redact);
        lines.push(`${number} ${outcome.source}${value === undefined ? '' : ` -> ${shortened(redact(show(value)))}`}`);
      }
    }
  }
  return `${lines.join('\n')}\n\n${screen}`;
}

function show(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function shortened(text: string): string {
  return text.length <= MAX_VALUE_SHOWN ? text : `${text.slice(0, MAX_VALUE_SHOWN)}... (${String(text.length - MAX_VALUE_SHOWN)} more characters)`;
}

function indent(text: string): string {
  return text.split('\n').map((line) => `   ${line}`).join('\n');
}
