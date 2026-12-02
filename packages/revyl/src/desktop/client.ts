/**
 * Revyl's HTTP API for computers: creating a Mac, starting and stopping one,
 * and the operations that run on it, an `exec` or a file write. Every call
 * carries the run's API key and is bounded by its caller's signal.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { RevylCredentials } from '../credentials.ts';
import { fields, retry, RevylApi, RevylHttpError, sleep } from '../http.ts';

const CONTROL_TIMEOUT_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A stop saves a persistent computer's disk first, which Revyl allows five minutes and ten seconds. */
const STOP_TIMEOUT_MS = 310_000;
/** How long a start refused with `run_conflict` is sent again: Revyl's 120 seconds for the last run's save, and some margin. */
const RUN_CONFLICT_MS = 150_000;
const RUN_CONFLICT_RETRY_MS = 2_000;
/** How long an upload's PUT, and then its move onto the Mac, may take; Revyl bounds the move at five minutes. */
const UPLOAD_TIMEOUT_MS = 600_000;
/** The largest file Revyl stages in one upload. */
const MAX_UPLOAD_BYTES = 1024 ** 3;

/** States a computer never leaves for `active` again under the same run. */
const ENDED = new Set(['failed', 'stopped', 'stopping', 'owner_lost', 'closing']);
/** How long a computer gets to become active after a create or start. */
const ACTIVE_TIMEOUT_MS = 600_000;

/** What an `exec` printed and how it ended. */
export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

export interface ExecOptions {
  /** Bytes on the program's stdin; with `argv`, at most 16,384 bytes. */
  readonly stdin?: Buffer | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs: number;
}

/** An operation's execution as Revyl's streamed route reports it, and the output that came before it. */
interface Streamed {
  readonly execution: Readonly<Record<string, unknown>>;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

export class RevylComputerClient {
  readonly #api: RevylApi;
  /** Whether each computer's host streams operations, as the first exec on it found. */
  readonly #streams = new Map<string, boolean>();

  constructor(credentials: RevylCredentials) {
    this.#api = new RevylApi(credentials);
  }

  /** Creates a Mac under the id the caller picked, deleted when it stops; Revyl stops it after `lifetimeSeconds` at the latest. */
  async create(id: string, lifetimeSeconds: number, signal: AbortSignal): Promise<void> {
    await retry(signal, () => this.#api.json('POST', '/api/v1/computer-runs', { computer_session_id: id, os: 'macos', persistent: false, timeout_seconds: lifetimeSeconds }, signal));
  }

  /**
   * Starts a stopped persistent computer again, from its saved disk. Revyl
   * refuses a start with `409 run_conflict` while the last run's save can
   * still be reported, up to 120 seconds after it stopped, so that refusal is
   * sent again until it passes.
   */
  async start(id: string, lifetimeSeconds: number, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + RUN_CONFLICT_MS;
    for (;;) {
      try {
        await retry(signal, () => this.#api.json('POST', `/api/v1/computer-runs/${encodeURIComponent(id)}/start`, { timeout_seconds: lifetimeSeconds }, signal));
        return;
      } catch (error) {
        if (!(error instanceof RevylHttpError && error.status === 409 && error.detail === 'run_conflict') || Date.now() >= deadline) throw error;
      }
      await sleep(RUN_CONFLICT_RETRY_MS, signal);
    }
  }

  /**
   * The id and state of the computer `reference` names, by its id or a
   * persistent computer's name: Revyl's read takes either, while its
   * operations take only the id.
   */
  async lookup(reference: string, signal: AbortSignal): Promise<{ readonly id: string; readonly state: string }> {
    const { id, state } = await this.#report(reference, signal);
    if (id === undefined || !UUID.test(id)) throw new Error(`Revyl reports no computer ${reference}`);
    if (state === undefined) throw new Error(`Revyl reports no state for computer ${reference}`);
    return { id, state };
  }

  /** The computer's state as Revyl reports it: `starting`, `active`, `stopped`, and so on. A persistent computer's name works in place of its id. */
  async state(id: string, signal: AbortSignal): Promise<string> {
    const { state } = await this.#report(id, signal);
    if (state === undefined) throw new Error(`Revyl reports no state for computer ${id}`);
    return state;
  }

  /** Waits while a persistent computer stops and saves its disk, resolving to the state it reaches; one still stopping after the time Revyl allows a save fails. */
  async waitWhileStopping(id: string, signal: AbortSignal): Promise<string> {
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    for (;;) {
      const state = await this.state(id, signal);
      if (state !== 'stopping') return state;
      if (Date.now() >= deadline) throw new Error(`Revyl computer ${id} was still stopping after ${Math.round(STOP_TIMEOUT_MS / 1000)} seconds`);
      await sleep(2_000, signal);
    }
  }

  /** Waits until the computer runs; one that failed or stopped instead, or is not active within 10 minutes, fails with Revyl's reason or its last state. */
  async waitUntilActive(id: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + ACTIVE_TIMEOUT_MS;
    for (;;) {
      const { state, failureReason } = await this.#report(id, signal);
      if (state === 'active') return;
      if (state !== undefined && ENDED.has(state)) throw new Error(`Revyl computer ${id} is ${state}${failureReason === undefined ? '' : `: ${failureReason}`}`);
      if (Date.now() >= deadline) throw new Error(`Revyl computer ${id} was not active within ${ACTIVE_TIMEOUT_MS / 60_000} minutes; its last state was ${state ?? 'not reported'}`);
      await sleep(2_000, signal);
    }
  }

  /**
   * The computer's state, and the reason its latest run failed. A persistent
   * computer's state is its own, `running` read as `active`: the run report
   * beside it describes its latest run, which stays `failed` or `stopped`
   * after the computer stopped.
   */
  async #report(id: string, signal: AbortSignal): Promise<{ readonly id: string | undefined; readonly state: string | undefined; readonly failureReason: string | undefined }> {
    const report = fields(await retry(signal, () => this.#api.json('GET', `/api/v1/computer-runs/${encodeURIComponent(id)}`, undefined, signal)));
    const persistent = fields(report.persistent).state;
    const state = typeof persistent === 'string' ? (persistent === 'running' ? 'active' : persistent) : report.state;
    return {
      id: typeof report.computer_session_id === 'string' ? report.computer_session_id : undefined,
      state: typeof state === 'string' ? state : undefined,
      failureReason: typeof report.failure_reason === 'string' ? report.failure_reason : undefined,
    };
  }

  /**
   * Stops the computer, again after a gateway error or a dropped connection
   * since a stop is idempotent. One Revyl no longer has (404) or already
   * stopped (409) counts as stopped.
   */
  async stop(id: string, signal: AbortSignal): Promise<void> {
    try {
      await retry(signal, () => this.#api.json('POST', `/api/v1/computer-runs/${encodeURIComponent(id)}/stop`, undefined, signal, { timeoutMs: STOP_TIMEOUT_MS }));
    } catch (error) {
      if (error instanceof RevylHttpError && (error.status === 404 || error.status === 409)) return;
      throw error;
    }
  }

  /**
   * Runs `argv` on the computer, as its `computer` user, and resolves with
   * its exit code and output whatever the code. The first exec on a computer
   * tries Revyl's streamed route, one request that answers when the program
   * ends, and the rest follow what it found: a host that does not stream
   * gets a submit and polls, as every host did before the route.
   */
  async exec(id: string, argv: readonly string[], options: ExecOptions, signal: AbortSignal): Promise<ExecResult> {
    const command = {
      kind: 'exec',
      argv_b64: argv.map(base64),
      timeout_ms: options.timeoutMs,
      ...(options.stdin === undefined ? {} : { stdin: options.stdin.toString('base64') }),
      ...(options.env === undefined ? {} : { env_b64: Object.fromEntries(Object.entries(options.env).map(([name, value]) => [name, base64(value)])) }),
    };
    let streamed: Streamed | undefined;
    if (this.#streams.get(id) !== false) {
      streamed = await this.#stream(id, command, options.timeoutMs, signal);
      this.#streams.set(id, streamed !== undefined);
    }
    const execution = streamed?.execution ?? (await this.#operation(id, command, options.timeoutMs, signal));
    const result = fields(execution.result);
    if (typeof result.exit_code !== 'number' || (execution.outcome !== 'succeeded' && execution.error_code !== 'exec_nonzero')) {
      throw new Error(`${argv[0] ?? 'exec'} on Revyl computer ${id} ended ${String(execution.outcome)}${typeof execution.error_code === 'string' ? ` (${execution.error_code})` : ''}`);
    }
    return { exitCode: result.exit_code, stdout: streamed?.stdout ?? decode(result.stdout), stderr: streamed?.stderr ?? decode(result.stderr) };
  }

  /**
   * Runs an operation through Revyl's streamed route: its output as lines of
   * JSON while the program writes it, then its result. Resolves to undefined,
   * having run nothing, where the route is missing (404, 405) or the
   * computer's host does not stream (409 `exec_stream_unsupported`).
   */
  async #stream(id: string, command: object, timeoutMs: number, signal: AbortSignal): Promise<Streamed | undefined> {
    const path = `/api/v1/computer-runs/${encodeURIComponent(id)}/operations/stream`;
    const body = { computer_session_id: id, request_id: randomUUID(), command };
    let response: Response;
    try {
      response = await retry(signal, () => this.#api.stream(path, body, signal, timeoutMs + CONTROL_TIMEOUT_MS));
    } catch (error) {
      if (error instanceof RevylHttpError && (error.status === 404 || error.status === 405 || (error.status === 409 && error.detail.includes('exec_stream_unsupported')))) return undefined;
      throw error;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const decoder = new TextDecoder();
    let pending = '';
    const read = (line: string): Streamed | undefined => {
      if (line.trim() === '') return undefined;
      const event = fields(JSON.parse(line));
      if (event.type === 'output') (event.stream === 'stderr' ? stderr : stdout).push(decode(event.data));
      if (event.type === 'error') throw new Error(`an operation on Revyl computer ${id} failed: ${typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail)}`);
      return event.type === 'result' ? { execution: fields(fields(event.response).execution), stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) } : undefined;
    };
    for await (const chunk of response.body ?? []) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        const done = read(line);
        if (done !== undefined) return done;
      }
    }
    // The last line may end the body without a newline.
    const last = read(pending + decoder.decode());
    if (last !== undefined) return last;
    throw new Error(`Revyl's stream of an operation on computer ${id} ended before its result`);
  }

  /** Writes a file of at most 64 KiB, its path relative to the computer's workspace. */
  async writeFile(id: string, file: string, data: Buffer, signal: AbortSignal): Promise<void> {
    const execution = await this.#operation(id, { kind: 'file_write', path_b64: base64(file), data: data.toString('base64') }, 60_000, signal);
    if (execution.outcome !== 'succeeded') {
      throw new Error(`writing ${file} on Revyl computer ${id} ended ${String(execution.outcome)}${typeof execution.error_code === 'string' ? ` (${execution.error_code})` : ''}`);
    }
  }

  /**
   * Uploads a file of up to 1 GiB through Revyl's staged storage: one PUT of
   * its bytes to a presigned URL, which a commit then moves to the path on
   * the Mac. Resolves to false, having sent nothing, when Revyl's API has no
   * staged uploads, so the caller writes the file in 64 KiB pieces instead.
   */
  async upload(id: string, file: string, data: Buffer, signal: AbortSignal): Promise<boolean> {
    // Past the limit, 64 KiB pieces would take hours, so the build fails here instead.
    if (data.length > MAX_UPLOAD_BYTES) throw new Error(`the app build is ${Math.ceil(data.length / 1024 ** 2)} MiB compressed, over the 1 GiB Revyl takes in one upload`);
    const uploads = `/api/v1/computer-runs/${encodeURIComponent(id)}/files/uploads`;
    let staged: Readonly<Record<string, unknown>>;
    try {
      staged = fields(await retry(signal, () => this.#api.json('POST', uploads, { size_bytes: data.length }, signal)));
    } catch (error) {
      if (error instanceof RevylHttpError && (error.status === 404 || error.status === 405)) return false;
      throw error;
    }
    if (typeof staged.transfer_id !== 'string' || typeof staged.upload_url !== 'string') throw new Error(`Revyl staged no upload of ${file}`);
    const transfer = `${uploads}/${encodeURIComponent(staged.transfer_id)}`;
    // A presigned URL is a credential: no error names it.
    const put = await fetch(staged.upload_url, { method: 'PUT', body: data, headers: { 'Content-Length': String(data.length) }, signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]) });
    if (!put.ok) throw new Error(`uploading ${file} to Revyl's storage answered ${put.status}`);
    let state = fields(await retry(signal, () => this.#api.json('POST', `${transfer}/commit`, { path_b64: base64(file) }, signal)));
    const deadline = Date.now() + UPLOAD_TIMEOUT_MS;
    while (state.state === 'pending') {
      if (Date.now() > deadline) throw new Error(`Revyl did not move ${file} onto computer ${id} within ${UPLOAD_TIMEOUT_MS / 60_000} minutes`);
      await sleep(500, signal);
      state = fields(await retry(signal, () => this.#api.json('GET', transfer, undefined, signal)));
    }
    if (state.state !== 'succeeded') throw new Error(`uploading ${file} to Revyl computer ${id} ended ${String(state.state)}${typeof state.error_code === 'string' ? ` (${state.error_code})` : ''}`);
    return true;
  }

  /**
   * Submits an operation and reads its result. The request id makes the
   * submit idempotent, so a submit that met a gateway error or a dropped
   * connection is sent again under the same id and runs once.
   */
  async #operation(id: string, command: object, timeoutMs: number, signal: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
    const requestId = randomUUID();
    const path = `/api/v1/computer-runs/${encodeURIComponent(id)}/operations`;
    let answer = fields(await retry(signal, () => this.#api.json('POST', path, { computer_session_id: id, request_id: requestId, command }, signal, { headers: { Prefer: 'respond-async' } })));
    const operationId = typeof answer.operation_id === 'string' ? answer.operation_id : operationIdFor(id, requestId);
    const deadline = Date.now() + timeoutMs + CONTROL_TIMEOUT_MS;
    for (let polls = 0; answer.execution === undefined || answer.evidence === 'pending'; polls += 1) {
      if (Date.now() > deadline) throw new Error(`Revyl computer ${id} did not finish an operation within ${timeoutMs} ms`);
      await sleep(polls < 20 ? 150 : 500, signal);
      answer = fields(await retry(signal, () => this.#api.json('GET', `${path}/${operationId}`, undefined, signal).catch((error: unknown) => {
        // The operation is recorded a moment after a 202; until then it reads as not found.
        if (error instanceof RevylHttpError && error.status === 404 && polls < 20) return {};
        throw error;
      })));
    }
    return fields(answer.execution);
  }
}

/** The operation id Revyl derives from a request id: a version 5 UUID of the request id in the computer's namespace. */
function operationIdFor(computerId: string, requestId: string): string {
  const hash = createHash('sha1').update(Buffer.from(computerId.replaceAll('-', ''), 'hex')).update(requestId).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Text as the padded URL-safe base64 Revyl takes for command text, so the edge never reads it as a shell line. */
function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64').replaceAll('+', '-').replaceAll('/', '_');
}

function decode(value: unknown): Buffer {
  return typeof value === 'string' ? Buffer.from(value, 'base64') : Buffer.alloc(0);
}
