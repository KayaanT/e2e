import { engineApp } from '../config/app.ts';
import type { ResolvedTarget } from '../config/resolve.ts';
import { EngineError } from '../engine/contract.ts';
import type { EngineDisposable } from '../engine/index.ts';
import { ConfigurationError, InfrastructureError, translateProvisioningError } from '../internal/errors.ts';
import { Deadline, MAX_TIMER_MS } from '../internal/time.ts';
import { isReadonlyArray } from '../internal/objects.ts';

export interface ProvisionScope {
  readonly runId: string;
  readonly projectRoot: string;
  readonly signal: AbortSignal;
  readonly headed: boolean;
  readonly reservedResources?: readonly string[] | undefined;
  readonly overrides?: object | undefined;
  readonly notice: (targetName: string, line: string) => void;
}

export interface ProvisionedResources {
  readonly resources?: readonly unknown[];
  readonly limit?: number;
}

export interface ReleaseScope {
  readonly timeoutMs: number;
  readonly onFailure: (cause: unknown) => void;
  readonly track?: (work: Promise<unknown>) => void;
}

interface Reservation extends EngineDisposable {
  readonly target: ResolvedTarget;
}

export class EngineResources {
  private readonly reservations: Reservation[] = [];
  private readonly idsByEngine = new Map<string, readonly string[]>();

  reservedResources(engineName: string): readonly string[] {
    return this.idsByEngine.get(engineName) ?? [];
  }

  async provision(target: ResolvedTarget, demand: number, scope: ProvisionScope): Promise<ProvisionedResources> {
    const engine = target.engine;
    if (engine.provision === undefined) return {};
    const label = ` while preparing engine ${engine.name} for target "${target.name}"`;
    try {
      const reservedResources = [...(scope.reservedResources ?? []), ...this.reservedResources(engine.name)];
      const result = await engine.provision({
        runId: scope.runId,
        targetName: target.name,
        app: engineApp(target.app),
        projectRoot: scope.projectRoot,
        headed: scope.headed,
        ...(reservedResources.length === 0 ? {} : { reservedResources }),
        ...(scope.overrides === undefined ? {} : { overrides: scope.overrides }),
        demand,
        signal: scope.signal,
        onEvent: (event) => scope.notice(target.name, event.message),
      });
      if (result === undefined) return {};
      const invalid = (message: string) => new EngineError('ENGINE_FAILURE', message, { retryable: false });
      if (typeof result !== 'object' || result === null) throw invalid('provision() must return { resources?, reservedResources?, limit?, dispose? }');

      const { dispose } = result;
      if (dispose !== undefined) {
        if (typeof dispose !== 'function') throw invalid('provision() dispose must be a function');
        this.reservations.push({ target, dispose: dispose.bind(result) });
      }
      const unknown = Object.keys(result).find((key) => key !== 'resources' && key !== 'reservedResources' && key !== 'limit' && key !== 'dispose');
      if (unknown !== undefined) throw invalid(`provision() returned unknown field "${unknown}". Return reservations in resources`);
      const { resources, limit, reservedResources: reserved } = result;
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw invalid('provision() limit must be a non-negative integer');
      if (resources !== undefined && !Array.isArray(resources)) throw invalid('provision() resources must be an array');
      if (resources?.length === 0 && demand > 0 && limit !== 0) throw invalid('provision() returned no resources to prepare a runtime with');
      if (reserved !== undefined) {
        const ids = isReadonlyArray(reserved) ? [...reserved] : undefined;
        if (ids === undefined || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
          throw invalid('provision() reservedResources must be an array of non-empty strings');
        }
        const prior = this.reservedResources(engine.name);
        if (ids.some((id) => prior.includes(id) || scope.reservedResources?.includes(id))) {
          throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `target "${target.name}" requested a resource that is already reserved by engine ${engine.name}`);
        }
        this.idsByEngine.set(engine.name, [...prior, ...ids]);
      }
      return { ...(resources === undefined ? {} : { resources }), ...(limit === undefined ? {} : { limit }) };
    } catch (cause) {
      throw translateProvisioningError(cause, label);
    }
  }

  async close(scope: ReleaseScope): Promise<void> {
    const deadline = new Deadline(scope.timeoutMs);
    this.idsByEngine.clear();
    await Promise.all(
      this.reservations.splice(0).map(async ({ target, dispose }) => {
        const label = `releasing what engine ${target.engine.name} prepared for target "${target.name}"`;
        try {
          const timeoutMs = deadline.remaining();
          await closeWithin(timeoutMs, label, (signal) => dispose({ signal, timeoutMs }), scope.track);
        } catch (cause) {
          scope.onFailure(translateProvisioningError(cause, ` while ${label}`));
        }
      }),
    );
  }
}

const CLOSE_GRACE_MS = 100;

async function closeWithin(
  timeoutMs: number, label: string, run: (signal: AbortSignal) => Promise<void>, track: ReleaseScope['track'],
): Promise<void> {
  const budget = new AbortController();
  const running = Promise.resolve().then(() => run(budget.signal));
  track?.(running);
  running.catch(() => budget.abort());
  if (timeoutMs === Number.POSITIVE_INFINITY) return running;
  const timedOut = (): InfrastructureError => new InfrastructureError('CLEANUP_TIMEOUT', `${label} timed out`);
  let timer: NodeJS.Timeout | undefined;
  const abandoned = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      budget.abort(timedOut());
      timer = setTimeout(() => reject(timedOut()), CLOSE_GRACE_MS);
    }, Math.min(timeoutMs, MAX_TIMER_MS));
  });
  try {
    await Promise.race([running, abandoned]);
  } finally {
    clearTimeout(timer);
    running.catch(() => undefined);
  }
}
