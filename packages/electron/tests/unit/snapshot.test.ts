import { describe, expect, it } from 'vitest';
import { DomSnapshot, type SnapshotDocument } from '../../src/snapshot.ts';

describe('unmaskableCount', () => {
  const strings = ['#document', 'BODY', 'DIV', 'INPUT', 'type', 'password', 'closed', 'open', 'IFRAME', 'text'];

  function documentWith(child: { name: number; attributes?: number[]; shadow?: number; rendered?: boolean; nested?: number }): SnapshotDocument {
    const names = [0, 1, 2, child.name];
    const parents = [-1, 0, 1, 2];
    const shadow = { index: [] as number[], value: [] as number[] };
    if (child.nested === undefined) {
      if (child.shadow !== undefined) {
        shadow.index.push(3);
        shadow.value.push(child.shadow);
      }
    } else {
      names.splice(3, 0, 2);
      parents.push(3);
      shadow.index.push(3, 4);
      shadow.value.push(child.shadow!, child.nested);
    }
    const last = names.length - 1;
    return {
      nodes: { nodeName: names, parentIndex: parents, attributes: names.map((_, at) => (at === last ? (child.attributes ?? []) : [])), shadowRootType: shadow },
      layout: { nodeIndex: child.rendered === false ? [0, 1, 2] : names.map((_, at) => at) },
    };
  }

  it('counts a rendered password field or nested document inside a closed shadow root', () => {
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 5], shadow: 6 }), strings).unmaskableCount()).toBe(1);
    expect(new DomSnapshot(documentWith({ name: 8, shadow: 6 }), strings).unmaskableCount()).toBe(1);
  });

  it('counts one inside an open shadow root that a closed one holds', () => {
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 5], shadow: 6, nested: 7 }), strings).unmaskableCount()).toBe(1);
  });

  it('leaves out what a selector reaches, what is not rendered, and what holds no secret', () => {
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 5], shadow: 7 }), strings).unmaskableCount()).toBe(0);
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 5] }), strings).unmaskableCount()).toBe(0);
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 5], shadow: 6, rendered: false }), strings).unmaskableCount()).toBe(0);
    expect(new DomSnapshot(documentWith({ name: 3, attributes: [4, 9], shadow: 6 }), strings).unmaskableCount()).toBe(0);
  });
});
