import { randomUUID } from 'node:crypto';
import { readSemanticsFunction, type RawNodeData } from '@e2e-dev/dom';

export const READ_SELECTOR_ENGINE = 'e2e-read';

const READS_KEY = 'e2e.locate.reads';

interface ReadSelectorBody {
  readonly token: string;
  readonly testIdAttribute: string;
  readonly secureFieldSelector: string;
}

export function readSelector(options: Omit<ReadSelectorBody, 'token'>): { readonly selector: string; readonly token: string } {
  const token = randomUUID();
  return { selector: `${READ_SELECTOR_ENGINE}=${JSON.stringify({ ...options, token })}`, token };
}

export const READ_SELECTOR_ENGINE_SOURCE = `() => {
  const read = (${readSemanticsFunction.toString()});
  const key = Symbol.for(${JSON.stringify(READS_KEY)});
  const queryAll = (root, selector) => {
    if (root.nodeType !== 1) return [];
    const body = JSON.parse(selector);
    const options = { testIdAttribute: body.testIdAttribute, secureFieldSelector: body.secureFieldSelector, mode: { kind: 'node' } };
    if (!Object.prototype.hasOwnProperty.call(root, key)) {
      Object.defineProperty(root, key, { value: new Map(), enumerable: false, configurable: false, writable: false });
    }
    root[key].set(body.token, read(root, options));
    return [root];
  };
  return { queryAll, query: (root, selector) => queryAll(root, selector)[0] ?? null };
}`;

export const takeReadsFunction = (
  subject: Element | Element[],
  arg: { readonly token: string; readonly elements?: Element[] },
): (RawNodeData | null)[] =>
  (Array.isArray(subject) ? subject : (arg.elements ?? [])).map((element) => {
    const reads = (element as Element & Record<symbol, Map<string, RawNodeData> | undefined>)[Symbol.for('e2e.locate.reads')];
    const read = reads?.get(arg.token) ?? null;
    reads?.delete(arg.token);
    return read;
  });
