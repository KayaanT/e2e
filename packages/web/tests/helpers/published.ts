import type { ElementHandle } from 'playwright-core';
import type { ListedTarget } from '../../src/refs.ts';

export class Published {
  private readonly targets = new Map<string, ListedTarget>();

  readonly commit = (id: string, target: ListedTarget): void => {
    this.targets.set(id, target);
  };

  element(id: string): Promise<ElementHandle<Element>> {
    const target = this.targets.get(id);
    if (target === undefined) throw new Error(`no published node ${id}`);
    return target.list.at(target.index);
  }

  ids(): string[] {
    return [...this.targets.keys()];
  }

  dispose(): void {
    for (const target of this.targets.values()) target.list.dispose();
    this.targets.clear();
  }
}
