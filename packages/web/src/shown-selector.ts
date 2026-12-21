import { readSemanticsFunction, SECURE_FIELD_SELECTOR } from '@e2e-dev/dom';

export const SHOWN_SELECTOR_ENGINE = 'e2e-shown';

export const SHOWN_SELECTOR = `${SHOWN_SELECTOR_ENGINE}=`;

export const SHOWN_SELECTOR_ENGINE_SOURCE = `() => {
  const read = (${readSemanticsFunction.toString()});
  const options = { testIdAttribute: '', secureFieldSelector: ${JSON.stringify(SECURE_FIELD_SELECTOR)}, mode: { kind: 'hidden' } };
  const queryAll = (root) => (read(root, options) ? [] : [root]);
  return { queryAll, query: (root) => queryAll(root)[0] ?? null };
}`;
