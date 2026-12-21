export type SessionEndedBy = 'agent' | 'idle' | 'step' | 'server';

export interface McpSessionSummary {
  readonly outcome: 'closed' | 'open-failed';
  readonly endedBy: SessionEndedBy | undefined;
  readonly openErrorCode: string | undefined;
  readonly platform: string | undefined;
  readonly engine: SessionEngine | undefined;
  readonly headed: boolean;
  readonly attached: boolean;
  readonly durationMs: number;
  readonly concurrent: number;
  readonly toolCalls: ReadonlyMap<string, number>;
  readonly projectToolCalls: number;
  readonly failedCalls: number;
  readonly errorCodes: ReadonlyMap<string, number>;
}

export interface SessionEngine {
  readonly name: string;
  readonly version: string;
}

export class SessionUsage {
  private readonly startedAt = Date.now();
  private readonly toolCalls = new Map<string, number>();
  private projectToolCalls = 0;
  private failedCalls = 0;
  private readonly errorCodes = new Map<string, number>();
  private target: { readonly platform: string; readonly engine: SessionEngine } | undefined;

  constructor(
    private readonly concurrent: number,
    private headed: boolean,
    private readonly attached: boolean,
  ) {}

  resolved(platform: string, engine: SessionEngine, headed = this.headed): void {
    this.headed = headed;
    this.target = { platform, engine };
  }

  called(name: string, project: boolean): void {
    if (project) this.projectToolCalls += 1;
    else this.toolCalls.set(name, (this.toolCalls.get(name) ?? 0) + 1);
  }

  failed(code: string | undefined): void {
    this.failedCalls += 1;
    if (code !== undefined) this.errorCodes.set(code, (this.errorCodes.get(code) ?? 0) + 1);
  }

  closed(endedBy: SessionEndedBy): McpSessionSummary {
    return {
      outcome: 'closed',
      endedBy,
      openErrorCode: undefined,
      platform: this.target?.platform,
      engine: this.target?.engine,
      headed: this.headed,
      attached: this.attached,
      durationMs: Date.now() - this.startedAt,
      concurrent: this.concurrent,
      toolCalls: new Map(this.toolCalls),
      projectToolCalls: this.projectToolCalls,
      failedCalls: this.failedCalls,
      errorCodes: new Map(this.errorCodes),
    };
  }

  openFailed(code: string): McpSessionSummary {
    return {
      outcome: 'open-failed',
      endedBy: undefined,
      openErrorCode: code,
      platform: this.target?.platform,
      engine: this.target?.engine,
      headed: this.headed,
      attached: this.attached,
      durationMs: Date.now() - this.startedAt,
      concurrent: this.concurrent,
      toolCalls: new Map(),
      projectToolCalls: 0,
      failedCalls: 0,
      errorCodes: new Map(),
    };
  }
}
