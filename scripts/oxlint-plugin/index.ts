import { definePlugin } from '@oxlint/plugins';
import { noChainedTypeAssertions } from './no-chained-type-assertions.ts';
import { noComplexCondition } from './no-complex-condition.ts';
import { noPlatformInCore } from './no-platform-in-core.ts';
import { noUncheckedJson } from './no-unchecked-json.ts';

export default definePlugin({
  meta: { name: 'e2e' },
  rules: {
    'no-chained-type-assertions': noChainedTypeAssertions,
    'no-complex-condition': noComplexCondition,
    'no-platform-in-core': noPlatformInCore,
    'no-unchecked-json': noUncheckedJson,
  },
});
