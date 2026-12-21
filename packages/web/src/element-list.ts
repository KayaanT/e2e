import type { ElementHandle, JSHandle } from 'playwright-core';
import { EngineError } from '@e2e-dev/core/engine';
import { navigationStaleOr } from './support.ts';

export class ElementList {
  private readonly resolved = new Map<number, Promise<ElementHandle<Element>>>();
  private disposed = false;

  constructor(readonly handle: JSHandle) {}

  async fetch(index: number): Promise<ElementHandle<Element>> {
    const handle = await this.handle
      .evaluateHandle((elements: Element[], at: number) => elements[at], index)
      .catch((cause: unknown) => {
        throw navigationStaleOr(cause, 'resolve observed node');
      });
    const element = handle.asElement();
    if (element === null) {
      void handle.dispose().catch(() => undefined);
      throw new EngineError('NODE_STALE', `observation node ${String(index)} lost its element`, { retryable: true });
    }
    return element;
  }

  at(index: number): Promise<ElementHandle<Element>> {
    if (this.disposed) return Promise.reject(staleList());
    let element = this.resolved.get(index);
    if (element === undefined) {
      element = this.fetch(index).then(
        (made) => {
          if (!this.disposed) return made;
          void made.dispose().catch(() => undefined);
          throw staleList();
        },
        (cause: unknown) => {
          this.resolved.delete(index);
          throw this.disposed ? staleList() : cause;
        },
      );
      this.resolved.set(index, element);
    }
    return element;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const element of this.resolved.values()) {
      void element.then((made) => made.dispose()).catch(() => undefined);
    }
    this.resolved.clear();
    void this.handle.dispose().catch(() => undefined);
  }
}

function staleList(): EngineError {
  return new EngineError('NODE_STALE', 'observation node references were released', { retryable: true });
}
