import { describe, it } from 'node:test';
import { RuleTester } from 'oxlint/plugins-dev';
import { requireDisableReason } from './require-disable-reason.ts';

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });
const missingReason = { messageId: 'missingReason' };
const vagueReason = { messageId: 'vagueReason' };
const preferOxlint = { messageId: 'preferOxlint' };

tester.run('e2e/require-disable-reason', requireDisableReason, {
  valid: [
    '// oxlint-disable-next-line no-control-regex -- the control range is the point\nconst re = /[\\x00-\\x1f]/;',
    '// oxlint-disable-next-line rule-a, rule-b -- the fixture mirrors a real third-party payload\nfoo();',
    'foo(); // oxlint-disable-line no-debugger -- a real CDP pause makes the disconnect deterministic',
    '/* oxlint-disable no-new-func\n * -- compiled to check its syntax,\n * never called\n */\nfoo();',
    '// oxlint-disable -- generated parser tables, regenerated from the grammar\nfoo();',
    '/* oxlint-enable no-new-func */\nfoo();',
    '// Prefer fixing code over adding an oxlint-disable-next-line comment.\nfoo();',
    '/** Explains when oxlint-disable is acceptable. */\nfoo();',
    "const text = '// eslint-disable-next-line no-new-func';",
  ],
  invalid: [
    { code: '// oxlint-disable-next-line no-control-regex\nconst re = /\\x1b/;', errors: [missingReason] },
    { code: '// oxlint-disable-next-line no-control-regex --\nconst re = /\\x1b/;', errors: [missingReason] },
    { code: '/* oxlint-disable no-new-func */\nfoo();', errors: [missingReason] },
    { code: '// oxlint-disable\nfoo();', errors: [missingReason] },
    { code: '// oxlint-disable-next-line no-debugger -- short one\nfoo();', errors: [vagueReason] },
    { code: '// oxlint-disable-next-line no-debugger -- temporary hack for now\nfoo();', errors: [vagueReason] },
    { code: '// oxlint-disable-next-line no-control-regex -- no control regex is needed\nfoo();', errors: [vagueReason] },
    { code: '// eslint-disable-next-line no-control-regex\nconst re = /\\x1b/;', errors: [preferOxlint, missingReason] },
    { code: '/* eslint-disable no-new-func -- compiled to check its syntax only */\nfoo();', errors: [preferOxlint] },
  ],
});
