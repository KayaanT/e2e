import { CLOSED_SHADOW_HELPERS_SOURCE } from './closed-shadow.ts';
import { readSemanticsFunction } from '@e2e-dev/dom';

export const EXACT_LABEL_SELECTOR_ENGINE = 'e2e-label';

const LABELABLE_SELECTOR =
  'button, input:not([type="hidden"]), textarea, select, meter, output, progress, [aria-label], [aria-labelledby]';

export interface ExactLabelSelectorBody {
  readonly value: string;
  readonly testIdAttribute: string;
  readonly secureFieldSelector: string;
}

export function exactLabelSelector(body: ExactLabelSelectorBody): string {
  return `${EXACT_LABEL_SELECTOR_ENGINE}=${JSON.stringify(body)}`;
}

export const EXACT_LABEL_SELECTOR_ENGINE_SOURCE = `() => {${CLOSED_SHADOW_HELPERS_SOURCE}
  const read = (${readSemanticsFunction.toString()});
  const normalize = (text) => text.replace(/\\s+/gu, ' ').trim();
  const queryAll = (root, selector) => {
    const body = JSON.parse(selector);
    const expected = normalize(body.value);
    const options = { testIdAttribute: body.testIdAttribute, secureFieldSelector: body.secureFieldSelector, mode: { kind: 'node' } };
    const candidates = matchesIn(root, ${JSON.stringify(LABELABLE_SELECTOR)}, []);
    for (const closed of closedRootsUnder(root, [])) matchesIn(closed, ${JSON.stringify(LABELABLE_SELECTOR)}, candidates);
    return candidates.filter((el) => (read(el, options).labels ?? []).some((label) => normalize(label) === expected));
  };
  return { queryAll, query: (root, selector) => queryAll(root, selector)[0] ?? null };
}`;
