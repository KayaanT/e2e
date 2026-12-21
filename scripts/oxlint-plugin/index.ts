import { definePlugin } from '@oxlint/plugins';
import { noBranchInitialization } from './no-branch-initialization.ts';
import { noChainedTypeAssertions } from './no-chained-type-assertions.ts';
import { noComments } from './no-comments.ts';
import { noComplexCondition } from './no-complex-condition.ts';
import { noIndirectTernary } from './no-indirect-ternary.ts';
import { noPlatformInCore } from './no-platform-in-core.ts';
import { noTestSleep } from './no-test-sleep.ts';
import { noUncheckedJson } from './no-unchecked-json.ts';
import { noWidenThenAssert } from './no-widen-then-assert.ts';
import { requireDisableReason } from './require-disable-reason.ts';

export default definePlugin({
  meta: { name: 'e2e' },
  rules: {
    'no-branch-initialization': noBranchInitialization,
    'no-chained-type-assertions': noChainedTypeAssertions,
    'no-comments': noComments,
    'no-complex-condition': noComplexCondition,
    'no-indirect-ternary': noIndirectTernary,
    'no-platform-in-core': noPlatformInCore,
    'no-test-sleep': noTestSleep,
    'no-unchecked-json': noUncheckedJson,
    'no-widen-then-assert': noWidenThenAssert,
    'require-disable-reason': requireDisableReason,
  },
});
