/**
 * The scripts that run on the Revyl Mac, run here as Node runs them there:
 * the relay between execs and its engine servers, over a unix socket, and the
 * server's rewrites of the runner's paths, with stub engine packages in place
 * of the desktop engine that needs a real Mac.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { frame, FrameReader, type Message } from '../../src/desktop/remote/frames.ts';
import { parseAnswer, type ExchangeAnswer, type ExchangeRequest } from '../../src/desktop/remote/wire.ts';

const REMOTE = path.join(import.meta.dirname, '../../src/desktop/remote');

let dir: string;
let children: ChildProcess[];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'e2e-revyl-remote-')));
  children = [];
});

afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

/** Copies the named scripts from the sources into `into`, as the transport copies them to the Mac. */
function install(into: string, names: readonly string[]): void {
  mkdirSync(into, { recursive: true });
  for (const name of names) copyFileSync(path.join(REMOTE, `${name}.ts`), path.join(into, `${name}.ts`));
}

function run(script: string, args: readonly string[], env: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, [script, ...args], { cwd: path.dirname(script), env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  return child;
}

describe('the relay on the Mac', () => {
  let socket: string;
  let relay: string;

  beforeEach(async () => {
    const engine = path.join(dir, 'engine');
    install(engine, ['relay', 'wire']);
    // The server the relay starts beside it: echoes its stdin with its variable, and says goodbye on stderr when stdin ends.
    writeFileSync(
      path.join(engine, 'server.ts'),
      "process.stdin.on('data', (chunk) => process.stdout.write(`${process.env.GREETING}:${chunk}`));\nprocess.stdin.on('end', () => { process.stderr.write('bye'); process.exit(7); });\n",
    );
    relay = path.join(engine, 'relay.ts');
    socket = path.join(dir, 'relay.sock');
    run(relay, ['serve', socket]);
    for (let tries = 0; ; tries += 1) {
      const probe = await exchange({ sessions: [], wait: 0, budget: 0 }).catch(() => undefined);
      if (probe !== undefined) break;
      if (tries > 100) throw new Error('the relay did not start');
      await delay(50);
    }
  });

  /** One exec's worth: the request on `relay exchange`'s stdin, and its answer. */
  async function exchange(request: ExchangeRequest): Promise<ExchangeAnswer> {
    const { code, stdout, stderr } = await exec(request);
    if (code !== 0) throw new Error(`exchange exited ${code}: ${stderr}`);
    return parseAnswer(stdout);
  }

  async function exec(request: ExchangeRequest): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const child = run(relay, ['exchange', socket]);
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.stdin!.end(JSON.stringify(request));
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    return { code, stdout, stderr };
  }

  const b64 = (text: string): string => Buffer.from(text).toString('base64');
  const text = (answer: ExchangeAnswer, id: string): string => Buffer.from(answer.output[id] ?? '', 'base64').toString('utf8');

  it("starts a server with the session's variables, carries its input, and waits for its answer", async () => {
    const answer = await exchange({ sessions: ['a'], open: [{ id: 'a', env: { GREETING: 'hi' } }], input: { a: b64('ping') }, wait: 5000, budget: 1_000_000 });

    expect(text(answer, 'a')).toBe('hi:ping');
    expect(answer.exited).toEqual({});
  });

  it('returns output over the budget in the next exchange, saying more is left', async () => {
    await exchange({ sessions: ['a'], open: [{ id: 'a', env: { GREETING: 'x' } }], wait: 0, budget: 0 });
    const first = await exchange({ sessions: ['a'], input: { a: b64('abcdef') }, wait: 5000, budget: 4 });
    const second = await exchange({ sessions: ['a'], received: { a: 4 }, wait: 0, budget: 1_000_000 });

    expect([text(first, 'a'), first.more]).toEqual(['x:ab', true]);
    expect([text(second, 'a'), second.more]).toEqual(['cdef', false]);
  });

  it("returns only the caller's sessions, and reports a closed one ended with its exit code and stderr", async () => {
    await exchange({ sessions: ['a', 'b'], open: [{ id: 'a', env: { GREETING: 'a' } }, { id: 'b', env: { GREETING: 'b' } }], wait: 0, budget: 0 });
    const mine = await exchange({ sessions: ['a'], input: { a: b64('1'), b: b64('2') }, wait: 5000, budget: 1_000_000 });
    let ended = await exchange({ sessions: ['a'], close: ['a'], wait: 5000, budget: 1_000_000 });
    while (ended.exited.a === undefined) ended = await exchange({ sessions: ['a'], wait: 5000, budget: 1_000_000 });

    expect(Object.keys(mine.output)).toEqual(['a']);
    expect(ended.exited.a).toEqual({ code: 7, signal: null, stderr: 'bye' });
    expect(text(await exchange({ sessions: ['b'], wait: 5000, budget: 1_000_000 }), 'b')).toBe('b:2');
  });

  it("wakes each waiting exchange for its own sessions' output, not only the latest one", async () => {
    await exchange({ sessions: ['a', 'b'], open: [{ id: 'a', env: { GREETING: 'a' } }, { id: 'b', env: { GREETING: 'b' } }], wait: 0, budget: 0 });
    const timed = (request: ExchangeRequest): Promise<{ answer: ExchangeAnswer; ms: number }> => {
      const started = Date.now();
      return exchange(request).then((answer) => ({ answer, ms: Date.now() - started }));
    };
    const forA = timed({ sessions: ['a'], wait: 4000, budget: 1_000_000 });
    await delay(300);
    const forB = timed({ sessions: ['b'], wait: 4000, budget: 1_000_000 });
    await delay(300);
    await exchange({ sessions: [], input: { a: b64('1') }, wait: 0, budget: 0 });
    const a = await forA;
    await exchange({ sessions: [], input: { b: b64('2') }, wait: 0, budget: 0 });
    const b = await forB;

    expect([text(a.answer, 'a'), text(b.answer, 'b')]).toEqual(['a:1', 'b:2']);
    expect(a.ms).toBeLessThan(3000);
    expect(b.ms).toBeLessThan(3000);
  }, 15_000);

  it('answers a request it cannot read, and a server it cannot start, with the reason, and keeps serving', async () => {
    const unread = await exec({ nope: true } as never);
    const broken = await exchange({ sessions: ['bad'], open: [{ id: 'bad', env: { BAD: 'a\u0000b' } }], wait: 5000, budget: 1_000_000 });
    const fine = await exchange({ sessions: ['ok'], open: [{ id: 'ok', env: { GREETING: 'still' } }], input: { ok: b64('up') }, wait: 5000, budget: 1_000_000 });

    expect([unread.code, parseAnswer(unread.stdout).error]).toEqual([0, 'the relay got a request it cannot read']);
    expect(broken.exited.bad).toEqual({ code: null, signal: null, stderr: expect.stringContaining('starting the engine server failed') });
    expect(text(fine, 'ok')).toBe('still:up');
  });

  it('keeps output for an exchange whose caller went away until the runner has it, and writes input sent again once', async () => {
    await exchange({ sessions: ['a'], open: [{ id: 'a', env: { GREETING: 'g' } }], wait: 0, budget: 0 });
    const gone = run(relay, ['exchange', socket]);
    gone.stdin!.end(JSON.stringify({ sessions: ['a'], received: { a: 0 }, wait: 5000, budget: 1_000_000 }));
    await delay(500);
    gone.kill('SIGKILL');
    await delay(200);
    const input: ExchangeRequest = { sessions: [], input: { a: b64('once') }, sent: { a: 0 }, wait: 0, budget: 0 };
    await exchange(input);
    const kept = await exchange({ sessions: ['a'], received: { a: 0 }, wait: 5000, budget: 1_000_000 });
    await exchange(input);
    const again = await exchange({ sessions: ['a'], received: { a: 6 }, wait: 1000, budget: 1_000_000 });

    expect(text(kept, 'a')).toBe('g:once');
    expect(text(again, 'a')).toBe('');
  });

  it('answers an exchange sent again after its answer was lost as it answered the first time, output and exit alike', async () => {
    const first: ExchangeRequest = { sessions: ['a'], open: [{ id: 'a', env: { GREETING: 'g' } }], input: { a: b64('ping') }, sent: { a: 0 }, received: { a: 0 }, wait: 5000, budget: 1_000_000 };
    const answered = await exchange(first);
    const resent = await exchange(first);
    const closing: ExchangeRequest = { sessions: ['a'], close: ['a'], received: { a: 6 }, wait: 5000, budget: 1_000_000 };
    let ended = await exchange(closing);
    while (ended.exited.a === undefined) ended = await exchange(closing);
    const endedAgain = await exchange(closing);

    expect([text(answered, 'a'), text(resent, 'a')]).toEqual(['g:ping', 'g:ping']);
    expect(ended.exited.a).toEqual({ code: 7, signal: null, stderr: 'bye' });
    expect(endedAgain.exited.a).toEqual(ended.exited.a);
  });

  it('reports a session it does not have as ended by a restart', async () => {
    const answer = await exchange({ sessions: ['gone'], wait: 0, budget: 1_000_000 });

    expect(answer.exited.gone?.stderr).toContain('has no such session: it restarted');
  });

  it('exits 3 when the relay is not running', async () => {
    socket = path.join(dir, 'nobody.sock');

    const { code, stderr } = await exec({ sessions: [], wait: 0, budget: 0 });
    expect(code).toBe(3);
    expect(stderr).toContain('the relay on the Mac is not running');
  });
});

describe('the engine server on the Mac', () => {
  /** A stub `serveEngine` that answers with what it was asked, writing a screenshot into the attempt's directory. */
  const STUB_CORE = `
let pending = Buffer.alloc(0);
let artifactsDir;
export async function serveEngine(_factory, { input, output }) {
  const reply = (id, result) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }));
    output.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body]));
  };
  const fs = await import('node:fs');
  const path = await import('node:path');
  for await (const chunk of input) {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const end = pending.indexOf('\\r\\n\\r\\n');
      if (end < 0) break;
      const length = Number(/Content-Length: (\\d+)/.exec(pending.subarray(0, end).toString())[1]);
      if (pending.length < end + 4 + length) break;
      const message = JSON.parse(pending.subarray(end + 4, end + 4 + length).toString());
      pending = pending.subarray(end + 4 + length);
      if (message.method === 'lifecycle/startAttempt') artifactsDir = message.params.artifactsDir;
      if (message.method === 'artifacts/screenshot') {
        if (message.params.path !== undefined) {
          reply(message.id, { path: message.params.path });
          continue;
        }
        fs.writeFileSync(path.join(artifactsDir, 'shot.png'), 'PNG-BYTES');
        reply(message.id, { path: 'shot.png' });
      } else {
        reply(message.id, { params: message.params, env: { FROM_ENGINE: '1' } });
      }
    }
  }
}
`;

  function stub(root: string, name: string, source: string): void {
    const pkg = path.join(root, 'node_modules', '@e2e-dev', name);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: `@e2e-dev/${name}`, type: 'module', exports: { './engine': './engine.js' } }));
    writeFileSync(path.join(pkg, 'engine.js'), source);
  }

  it("moves the runner's paths and environment onto the Mac, returns screenshots in the attempt's directory as their bytes and removes them there, and hands the workers the computer", async () => {
    const engine = path.join(dir, 'engine');
    install(engine, ['server', 'frames']);
    stub(engine, 'core', STUB_CORE);
    stub(engine, 'desktop', 'export const desktop = () => ({});\n');
    const server = run(path.join(engine, 'server.ts'), [], { E2E_REVYL_COMPUTER: 'computer-1', E2E_REVYL_APP: '/mac/apps/abc/My.app', HOME: '/Users/computer', PATH: '/mac/bin' });
    let stderr = '';
    server.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));

    const requests: Message[] = [
      { id: 1, method: 'lifecycle/prepare', params: { projectRoot: '/runner/project', env: { HOME: '/home/runner', PATH: '/usr/local/bin', RUNNER_SECRET: 'leak' }, app: { bundleId: 'dev.e2e.greeter', appPath: 'build/My.app' } } },
      { id: 2, method: 'lifecycle/startAttempt', params: { attemptId: 'greets/1', artifactsDir: '/runner/artifacts/greets-1' } },
      { id: 3, method: 'artifacts/screenshot', params: {} },
      { id: 4, method: 'lifecycle/init', params: { projectRoot: '/runner/project' } },
      { id: 5, method: 'artifacts/screenshot', params: { path: '../outside.png' } },
      { id: 6, method: 'artifacts/screenshot', params: { path: 'link.png' } },
      { id: 7, method: 'lifecycle/finish', params: {} },
    ];
    mkdirSync(path.join(dir, 'artifacts', 'greets_1'), { recursive: true });
    writeFileSync(path.join(dir, 'artifacts', 'outside.png'), 'KEEP');
    symlinkSync(path.join(dir, 'artifacts', 'outside.png'), path.join(dir, 'artifacts', 'greets_1', 'link.png'));
    for (const request of requests) server.stdin!.write(frame(request));
    const reader = new FrameReader();
    const answers: Message[] = [];
    for await (const chunk of server.stdout!) {
      answers.push(...reader.push(chunk as Buffer).flatMap(({ message }) => (message === undefined ? [] : [message])));
      if (answers.length >= requests.length) break;
    }
    server.stdin!.end();

    expect(stderr).toBe('');
    expect(existsSync(path.join(dir, 'artifacts', 'greets_1', 'shot.png'))).toBe(false);
    expect(answers.map((answer) => answer.result)).toEqual([
      {
        params: { projectRoot: path.join(dir, 'project'), env: expect.objectContaining({ HOME: '/Users/computer', PATH: '/mac/bin' }), app: { bundleId: 'dev.e2e.greeter', appPath: '/mac/apps/abc/My.app' } },
        env: { FROM_ENGINE: '1', E2E_REVYL_COMPUTER: 'computer-1', E2E_REVYL_APP: '/mac/apps/abc/My.app' },
      },
      { params: { attemptId: 'greets/1', artifactsDir: path.join(dir, 'artifacts', 'greets_1') }, env: { FROM_ENGINE: '1' } },
      { data: Buffer.from('PNG-BYTES').toString('base64'), mediaType: 'image/png' },
      { params: { projectRoot: path.join(dir, 'project'), env: expect.objectContaining({ HOME: '/Users/computer', PATH: '/mac/bin' }) }, env: { FROM_ENGINE: '1' } },
      { path: '../outside.png' },
      { path: 'link.png' },
      { params: { env: expect.objectContaining({ HOME: '/Users/computer', PATH: '/mac/bin' }) }, env: { FROM_ENGINE: '1' } },
    ]);
    expect(existsSync(path.join(dir, 'artifacts', 'outside.png'))).toBe(true);
    expect((answers[0]!.result as { params: { env: Record<string, string> } }).params.env.RUNNER_SECRET).toBeUndefined();
  });
});
