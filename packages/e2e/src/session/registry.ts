import type { Engine } from '@e2e-dev/core/lib/engine/index';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';
import { uuidv7 } from '@e2e-dev/core/lib/internal/ids';
import { sessionHints, type SessionGateway, type SessionHints } from '../session-tools/surface.ts';

const ENDED_KEPT = 32;

export interface NamedSession {
  readonly id: string;
  readonly target: { readonly name: string };
}

type Phase<S> =
  | { readonly phase: 'opening' }
  | { readonly phase: 'live'; readonly session: S }
  | { readonly phase: 'closing'; readonly session: S; readonly reason: string; readonly closed: Promise<string> };

interface Entry<S> {
  phase: Phase<S>;
  config: string | undefined;
  engine: Engine | undefined;
  opened: Promise<unknown>;
}

export class SessionRegistry<S extends NamedSession> {
  private readonly entries = new Map<string, Entry<S>>();
  private readonly ended = new Map<string, string>();
  private draining = false;

  private readonly hints: SessionHints;

  constructor(
    private readonly limit: number,
    gateway: SessionGateway = 'mcp',
  ) {
    this.hints = sessionHints(gateway);
  }

  get hasLive(): boolean {
    return this.liveCount > 0;
  }

  get hasAny(): boolean {
    return this.entries.size > 0;
  }

  get liveCount(): number {
    return this.live().length;
  }

  list(): readonly S[] {
    return this.live();
  }

  admit<T>(open: (id: string) => Promise<T>): Promise<T> {
    if (this.draining) return Promise.reject(new ConfigurationError('SESSION_OPEN', 'the server is shutting down; no session can open'));
    if (this.entries.size >= this.limit) return Promise.reject(this.limitReached());
    const id = uuidv7();
    const entry: Entry<S> = { phase: { phase: 'opening' }, config: undefined, engine: undefined, opened: Promise.resolve() };
    this.entries.set(id, entry);
    const opened = open(id).catch((cause: unknown) => {
      this.entries.delete(id);
      throw cause;
    });
    entry.opened = opened;
    return opened;
  }

  claimConfig(id: string, config: string): void {
    const holder = this.others(id).find(([, entry]) => entry.config !== undefined && entry.config !== config);
    if (holder !== undefined) {
      const [holderId, entry] = holder;
      throw new ConfigurationError(
        'CONFIG_IN_USE',
        `session ${holderId} is open on ${entry.config}; sessions open at once share one config, because credentials and secrets resolve process-wide; open this one the same way, or close every session on it first`,
      );
    }
    this.require(id).config = config;
  }

  claimEngine(id: string, target: string, engine: Engine): void {
    const holder = this.others(id).find(([, entry]) => entry.engine === engine);
    if (holder !== undefined) {
      const [holderId] = holder;
      throw new ConfigurationError(
        'ENGINE_IN_USE',
        `target "${target}" gets its engine instance from a package, so every session shares it, and session ${holderId} is driving it; create the engine in the config or a file it imports by path, or ${this.hints.closeSessionFirst(holderId)}`,
      );
    }
    this.require(id).engine = engine;
  }

  activate(session: S): void {
    this.require(session.id).phase = { phase: 'live', session };
  }

  isLive(id: string): boolean {
    return this.entries.get(id)?.phase.phase === 'live';
  }

  resolve(id: string | undefined): S {
    if (id !== undefined) {
      const phase = this.entries.get(id)?.phase;
      if (phase?.phase === 'live') return phase.session;
      if (phase?.phase === 'closing') throw new ConfigurationError('NO_SESSION', `session "${id}" is closing (${phase.reason})`);
      const ended = this.ended.get(id);
      if (ended !== undefined) throw new ConfigurationError('NO_SESSION', `session "${id}" ended: ${ended}; call ${this.hints.openName} for a new one`);
      const live = this.live();
      throw new ConfigurationError('NO_SESSION', `session "${id}" is not open; ${live.length === 0 ? 'no session is open' : `open: ${describe(live)}`}`);
    }
    const live = this.live();
    const [only] = live;
    if (only === undefined) {
      const previous = [...this.ended.values()].at(-1);
      throw new ConfigurationError('NO_SESSION', `no session is open; call ${this.hints.openName} first${previous === undefined ? '' : ` (the previous session ended: ${previous})`}`);
    }
    if (live.length > 1) throw new ConfigurationError('SESSION_REQUIRED', `${live.length} sessions are open; ${this.hints.passSessionPrompt}: ${describe(live)}`);
    return only;
  }

  close(id: string | undefined, reason: string, teardown: (session: S) => Promise<string>): Promise<string> {
    const phase = id === undefined ? undefined : this.entries.get(id)?.phase;
    if (phase?.phase === 'closing') return phase.closed;
    const session = this.resolve(id);
    const closed = teardown(session).finally(() => {
      this.entries.delete(session.id);
      this.remember(session.id, reason);
    });
    this.require(session.id).phase = { phase: 'closing', session, reason, closed };
    return closed;
  }

  async closeAll(reason: string, teardown: (session: S) => Promise<string>): Promise<string[]> {
    this.draining = true;
    const snapshot = [...this.entries];
    const closes: Promise<string>[] = [];
    for (const [id, entry] of snapshot) {
      if (entry.phase.phase === 'closing') closes.push(entry.phase.closed);
      else if (entry.phase.phase === 'live') closes.push(this.close(id, reason, teardown));
    }
    await Promise.allSettled(snapshot.map(([, entry]) => entry.opened));
    for (const [id] of snapshot) {
      const current = this.entries.get(id);
      if (current?.phase.phase === 'live') closes.push(this.close(id, reason, teardown));
    }
    const settled = await Promise.allSettled(closes);
    const failed = settled.find((close) => close.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
    return settled.flatMap((close) => (close.status === 'fulfilled' ? [close.value] : []));
  }

  private others(id: string): [string, Entry<S>][] {
    return [...this.entries].filter(([other]) => other !== id);
  }

  private live(): S[] {
    return [...this.entries.values()].flatMap((entry) => (entry.phase.phase === 'live' ? [entry.phase.session] : []));
  }

  private require(id: string): Entry<S> {
    const entry = this.entries.get(id);
    if (entry === undefined) throw new Error(`session ${id} is not admitted`);
    return entry;
  }

  private limitReached(): ConfigurationError {
    const slots = [...this.entries.values()].map((entry) =>
      entry.phase.phase === 'opening' ? 'one opening' : `${describe([entry.phase.session])}${entry.phase.phase === 'closing' ? ' (closing)' : ''}`,
    );
    return new ConfigurationError(
      'SESSION_OPEN',
      `no session slot is free (${this.hints.maxSessionsFlag(this.limit)}): ${slots.join(', ')}; ${this.hints.closeOneFirst}`,
    );
  }

  private remember(id: string, reason: string): void {
    this.ended.set(id, reason);
    const [oldest] = this.ended.keys();
    if (this.ended.size > ENDED_KEPT && oldest !== undefined) this.ended.delete(oldest);
  }
}

function describe(sessions: readonly NamedSession[]): string {
  return sessions.map((session) => `${session.id} on "${session.target.name}"`).join(', ');
}
