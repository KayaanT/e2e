interface RareStrings {
  readonly index: readonly number[];
  readonly value: readonly number[];
}

export interface SnapshotDocument {
  readonly nodes: {
    readonly nodeName?: readonly number[];
    readonly attributes?: readonly (readonly number[])[];
    readonly parentIndex?: readonly number[];
    readonly shadowRootType?: RareStrings;
  };
  readonly layout: {
    readonly nodeIndex: readonly number[];
  };
}

export const MASKED_TAGS: readonly string[] = ['IFRAME', 'FRAME', 'WEBVIEW', 'EMBED', 'OBJECT'];

export class DomSnapshot {
  private readonly strings: readonly string[];
  private readonly names: readonly number[];
  private readonly parents: readonly number[];
  private readonly attributePairs: readonly (readonly number[])[];
  private readonly closedShadow: ReadonlySet<number>;
  private readonly rendered: ReadonlySet<number>;

  constructor(document: SnapshotDocument, strings: readonly string[]) {
    const { nodes, layout } = document;
    this.strings = strings;
    this.names = nodes.nodeName ?? [];
    this.parents = nodes.parentIndex ?? [];
    this.attributePairs = nodes.attributes ?? [];
    this.rendered = new Set(layout.nodeIndex);
    const types = nodes.shadowRootType;
    this.closedShadow = new Set(types?.index.filter((_, at) => strings[types.value[at]!] === 'closed'));
  }

  unmaskableCount(): number {
    if (this.closedShadow.size === 0) return 0;
    let count = 0;
    this.names.forEach((_, index) => {
      if (!this.rendered.has(index)) return;
      const name = this.strings[this.names[index]!] ?? '';
      if (!this.isPassword(name, index) && !MASKED_TAGS.includes(name)) return;
      for (let at = index; at >= 0; at = this.parents[at] ?? -1) {
        if (this.closedShadow.has(at)) {
          count += 1;
          return;
        }
      }
    });
    return count;
  }

  private isPassword(name: string, index: number): boolean {
    if (name !== 'INPUT') return false;
    const pairs = this.attributePairs[index] ?? [];
    for (let at = 0; at + 1 < pairs.length; at += 2) {
      if ((this.strings[pairs[at]!] ?? '').toLowerCase() === 'type') return (this.strings[pairs[at + 1]!] ?? '').toLowerCase() === 'password';
    }
    return false;
  }
}
