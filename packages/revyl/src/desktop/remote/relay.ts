/**
 * The relay on the Revyl Mac, between the runner and the engine servers.
 * Revyl's API reaches a computer only through short execs that run one at a
 * time, with no stream into a running process and no port, so the engine
 * servers live under a LaunchAgent (`serve`), in the desktop session where
 * they hold Accessibility and Screen Recording, and each exec the runner
 * sends runs `exchange`: it hands the relay the protocol bytes the runner
 * wrote, waits for the servers' answers, and prints them.
 *
 * Copied to the Mac with `server.ts`, `frames.ts`, and `wire.ts`; imports nothing but Node.
 */

import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRequest, type ExchangeAnswer, type ExchangeRequest, type SessionExit } from './wire.ts';

interface Session {
  readonly child: ChildProcess | undefined;
  /** Output the runner has not acknowledged, from byte `acked` of all the server wrote. */
  chunks: Buffer[];
  acked: number;
  /** Bytes of the runner's input written to the server. */
  written: number;
  stderr: string;
  exit: Omit<SessionExit, 'stderr'> | undefined;
}

const STDERR_TAIL = 4096;
const CLOSE_GRACE_MS = 5000;
/** How long the relay keeps gathering once the first output arrived, so a reply and the notes after it travel together. */
const COALESCE_MS = 25;
/** How long a session that ended is kept after its exit was reported, for an exchange the runner sends again. */
const FORGET_MS = 600_000;

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(here, `server${path.extname(fileURLToPath(import.meta.url))}`);

/**
 * Serves exchanges on `socket`. An exchange can arrive twice, when the exec
 * that carried it failed on the runner's side: the input of each session is
 * written once by its offset, and output stays until the runner says it has
 * it, so the answer to the second is the answer the first would have given.
 */
function serve(socket: string): void {
  const sessions = new Map<string, Session>();
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const waiter of waiters) waiter();
  };

  const start = (id: string, env: Readonly<Record<string, string>>): void => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(process.execPath, [SERVER], { cwd: here, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (cause) {
      sessions.set(id, { child: undefined, chunks: [], acked: 0, written: 0, stderr: `starting the engine server failed: ${cause instanceof Error ? cause.message : String(cause)}`, exit: { code: null, signal: null } });
      return;
    }
    const session: Session = { child, chunks: [], acked: 0, written: 0, stderr: '', exit: undefined };
    sessions.set(id, session);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      session.chunks.push(chunk);
      wake();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      session.stderr = (session.stderr + chunk.toString('utf8')).slice(-STDERR_TAIL);
    });
    child.on('error', (cause) => {
      session.stderr += `\n${cause.message}`;
    });
    child.on('close', (code, signal) => {
      session.exit = { code, signal };
      wake();
    });
  };

  /** Opens, writes, closes, and lets go of the output the runner acknowledged. */
  const apply = (request: ExchangeRequest): void => {
    for (const { id, env } of request.open ?? []) if (!sessions.has(id)) start(id, env);
    for (const [id, received] of Object.entries(request.received ?? {})) {
      const session = sessions.get(id);
      if (session === undefined || received <= session.acked) continue;
      const all = Buffer.concat(session.chunks);
      session.chunks = [all.subarray(Math.min(all.length, received - session.acked))];
      session.acked = Math.min(received, session.acked + all.length);
    }
    for (const [id, bytes] of Object.entries(request.input ?? {})) {
      const session = sessions.get(id);
      if (session === undefined) continue;
      const offset = request.sent?.[id] ?? session.written;
      if (offset > session.written) throw new Error(`input for session ${id} starts at byte ${offset}, past the ${session.written} its server has`);
      const fresh = Buffer.from(bytes, 'base64').subarray(session.written - offset);
      session.written += fresh.length;
      if (fresh.length > 0) session.child?.stdin?.write(fresh);
    }
    for (const id of request.close ?? []) {
      const child = sessions.get(id)?.child;
      child?.stdin?.end();
      setTimeout(() => child?.kill('SIGKILL'), CLOSE_GRACE_MS).unref();
    }
  };

  const answer = (request: ExchangeRequest): ExchangeAnswer => {
    const output: Record<string, string> = {};
    const exited: Record<string, SessionExit> = {};
    let left = request.budget;
    let more = false;
    for (const id of request.sessions) {
      const session = sessions.get(id);
      if (session === undefined) {
        exited[id] = { code: null, signal: null, stderr: 'the relay on the Mac has no such session: it restarted, which ends every server it ran' };
        continue;
      }
      const all = Buffer.concat(session.chunks);
      session.chunks = all.length === 0 ? [] : [all];
      const taken = all.subarray(0, Math.max(0, left));
      left -= taken.length;
      if (taken.length > 0) output[id] = taken.toString('base64');
      if (taken.length < all.length) more = true;
      else if (session.exit !== undefined) {
        exited[id] = { ...session.exit, stderr: session.stderr.trim() };
        setTimeout(() => sessions.delete(id), FORGET_MS).unref();
      }
    }
    return { output, exited, more };
  };

  rmSync(socket, { force: true });
  createServer((connection) => {
    let line = '';
    let gone = false;
    let wakeMine: (() => void) | undefined;
    connection.setEncoding('utf8');
    connection.on('error', () => {});
    connection.on('close', () => {
      gone = true;
      wakeMine?.();
    });
    connection.on('data', (chunk: string) => {
      if (line.endsWith('\n')) return;
      line += chunk;
      if (line.endsWith('\n')) void handle(line);
    });

    const handle = async (text: string): Promise<void> => {
      let reply: ExchangeAnswer;
      try {
        const request = parseRequest(text);
        apply(request);
        const ready = (): boolean => gone || request.sessions.some((id) => { const session = sessions.get(id); return session === undefined || session.chunks.some((chunk) => chunk.length > 0) || session.exit !== undefined; });
        if (!ready() && request.wait > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, request.wait);
            function done(): void {
              waiters.delete(waiter);
              wakeMine = undefined;
              clearTimeout(timer);
              resolve();
            }
            function waiter(): void {
              if (!ready()) return;
              waiters.delete(waiter);
              setTimeout(done, gone ? 0 : COALESCE_MS);
            }
            waiters.add(waiter);
            wakeMine = waiter;
          });
        }
        // Output for a caller that is gone stays for the runner's next exchange.
        if (gone) return;
        reply = answer(request);
      } catch (cause) {
        reply = { output: {}, exited: {}, more: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
      connection.end(`${JSON.stringify(reply)}\n`);
    };
  }).listen(socket);
}

/** One exec: the request on stdin to the relay, its answer to stdout. Exits 3 when the relay is not running. */
async function exchange(socket: string): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const connection = createConnection(socket);
  connection.on('error', (cause) => {
    process.stderr.write(`the relay on the Mac is not running: ${cause.message}\n`);
    process.exit(3);
  });
  connection.write(Buffer.concat([...chunks, Buffer.from('\n')]));
  connection.pipe(process.stdout);
}

const [mode, socket] = process.argv.slice(2);
if (socket === undefined) throw new Error('usage: relay serve|exchange <socket>');
if (mode === 'serve') serve(socket);
else if (mode === 'exchange') await exchange(socket);
else throw new Error(`unknown mode ${String(mode)}`);
