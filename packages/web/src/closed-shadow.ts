import { CLOSED_SHADOW_ROOTS_INIT_SCRIPT, CLOSED_SHADOW_ROOTS_KEY } from '@e2e-dev/dom';

export { CLOSED_SHADOW_ROOTS_INIT_SCRIPT, CLOSED_SHADOW_ROOTS_KEY };

export const CLOSED_SHADOW_SELECTOR_ENGINE = 'e2e-closed';

export const SEARCH_ROOTS_SELECTOR_ENGINE = 'e2e-roots';

export const CLOSED_SHADOW_HELPERS_SOURCE = `
  const key = Symbol.for(${JSON.stringify(CLOSED_SHADOW_ROOTS_KEY)});
  const tracked = key in globalThis;
  const roots = globalThis[key];
  const closedRootsUnder = (root, out) => {
    if (!tracked || roots.count === 0) return out;
    const scan = (el) => {
      const closed = roots.get(el);
      if (closed !== undefined) out.push(closed);
      const nested = el.shadowRoot ?? closed;
      if (nested !== undefined && nested !== null) closedRootsUnder(nested, out);
    };
    if (root.nodeType === 1) scan(root);
    for (const el of root.querySelectorAll('*')) scan(el);
    return out;
  };
  const matchesIn = (root, selector, out) => {
    for (const el of root.querySelectorAll(selector)) out.push(el);
    if (root.nodeType === 1 && root.shadowRoot !== null) matchesIn(root.shadowRoot, selector, out);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot !== null) matchesIn(el.shadowRoot, selector, out);
    }
    return out;
  };`;

const CLOSED_SHADOW_SELECTOR_ENGINE_SOURCE = `() => {${CLOSED_SHADOW_HELPERS_SOURCE}
  const queryAll = (root, selector) => {
    if (!tracked) throw new Error('closed-shadow root tracking is unavailable for this document');
    const out = [];
    for (const closed of closedRootsUnder(root, [])) matchesIn(closed, selector, out);
    return out;
  };
  return { queryAll, query: (root, selector) => queryAll(root, selector)[0] ?? null };
}`;

const SEARCH_ROOTS_SELECTOR_ENGINE_SOURCE = `() => {${CLOSED_SHADOW_HELPERS_SOURCE}
  const queryAll = (root, selector) => {
    if (selector === '') return [root, ...closedRootsUnder(root, [])];
    const out = matchesIn(root, selector, []);
    for (const closed of closedRootsUnder(root, [])) matchesIn(closed, selector, out);
    return out;
  };
  return { queryAll, query: (root, selector) => queryAll(root, selector)[0] ?? null };
}`;

export const CLOSED_SHADOW_SELECTOR_ENGINES: readonly { readonly name: string; readonly source: string }[] = [
  { name: CLOSED_SHADOW_SELECTOR_ENGINE, source: CLOSED_SHADOW_SELECTOR_ENGINE_SOURCE },
  { name: SEARCH_ROOTS_SELECTOR_ENGINE, source: SEARCH_ROOTS_SELECTOR_ENGINE_SOURCE },
];
