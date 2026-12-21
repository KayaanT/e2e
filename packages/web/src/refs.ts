import { EngineError, type EngineSnapshot, type NodeRef } from '@e2e-dev/core/engine';
import type { ElementList } from './element-list.ts';
import type { ActionTarget } from './support.ts';

const MAX_STORED_REFS = 2048;

export interface ListedTarget {
  readonly kind: 'listed';
  readonly list: ElementList;
  readonly index: number;
}

export interface CapturedObservation {
  readonly snapshot: EngineSnapshot;
  readonly generation: Map<string, ListedTarget>;
}

export class RefIds {
  private counter = 0;

  next(): number {
    this.counter += 1;
    return this.counter;
  }

  reserve(count: number): number {
    const first = this.counter + 1;
    this.counter += count;
    return first;
  }
}

export class RefRegistry {
  private capture = 0;
  private readonly located = new Map<string, ActionTarget>();
  private observation = new Map<string, ListedTarget>();

  constructor(private readonly ids = new RefIds()) {}

  mintId(): string {
    return `n${this.ids.next()}`;
  }

  reserveIds(count: number): number {
    return this.ids.reserve(count);
  }

  storeLocated(target: ActionTarget): string {
    const id = this.mintId();
    this.located.set(id, target);
    for (const [oldest, evicted] of this.located) {
      if (this.located.size <= MAX_STORED_REFS) break;
      this.located.delete(oldest);
      if (evicted.kind === 'element') void evicted.element.dispose().catch(() => undefined);
    }
    return id;
  }

  async lookup(ref: NodeRef): Promise<ActionTarget> {
    const located = this.located.get(ref.id);
    if (located !== undefined) return located;
    return { kind: 'element', element: await this.observedElement(ref.id) };
  }

  async observedElement(id: string) {
    const observed = this.observation.get(id);
    if (observed === undefined) {
      throw new EngineError('NODE_STALE', `node reference ${id} is stale`, { retryable: true });
    }
    return observed.list.at(observed.index);
  }

  beginCapture(): number {
    this.capture += 1;
    return this.capture;
  }

  publish(capture: number, { snapshot, generation }: CapturedObservation): void {
    if (capture !== this.capture) {
      throw new EngineError('NODE_STALE', 'observation capture was superseded', { retryable: true });
    }
    if (snapshot.treeUnavailable === true) this.clear();
    RefRegistry.dispose(this.observation);
    this.observation = generation;
  }

  clear(): void {
    this.capture += 1;
    RefRegistry.dispose(this.observation);
    this.observation = new Map();
    RefRegistry.dispose(this.located);
    this.located.clear();
  }

  static dispose(generation: ReadonlyMap<string, ActionTarget | ListedTarget>): void {
    const lists = new Set<ElementList>();
    for (const target of generation.values()) {
      if (target.kind === 'listed') lists.add(target.list);
      else if (target.kind === 'element') void target.element.dispose().catch(() => undefined);
    }
    for (const list of lists) list.dispose();
  }
}
