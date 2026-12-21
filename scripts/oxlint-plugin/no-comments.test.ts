import { describe, it } from 'node:test';
import { RuleTester } from 'oxlint/plugins-dev';
import { noComments } from './no-comments.ts';

RuleTester.describe = describe;
RuleTester.it = it;

const tsTester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });
const tsxTester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

const forbidden = { messageId: 'forbidden' };
const forbiddenJsdoc = { messageId: 'forbiddenJsdoc' };

tsTester.run('e2e/no-comments', noComments, {
  valid: [
    '#!/usr/bin/env node\nexport const x = 1;\n',
    '// oxlint-disable-next-line no-control-regex -- matches ESC byte\nconst re = /\\x1b/;\n',
    '/* oxlint-disable no-new-func -- syntax check only */\nfoo();\n/* oxlint-enable no-new-func */\n',
    '// @ts-expect-error string is not assignable to number\nconst n: number = "a";\n',
    '// Copyright (c) 2026 Example, MIT License.\nexport const x = 1;\n',
    '// Adapted from anti-slop (https://example.com),\n// Copyright (c) 2026 Example, MIT License.\nexport const x = 1;\n',
    '/**\n * Adapted from microsoft/playwright.\n * Copyright Microsoft Corporation. Licensed under the Apache License 2.0.\n */\nexport const x = 1;\n',
    '// SPDX-License-Identifier: Apache-2.0\nexport const x = 1;\n',
    {
      code: '/** Public function. */\nexport function run(): void {}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
    },
    {
      code: '/** Public options. */\nexport interface Options {\n  /** Timeout in ms. */\n  timeout?: number;\n  /** Nested config. */\n  nested?: {\n    /** Retry count. */\n    retries: number;\n  };\n}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['Options'] }],
    },
    {
      code: '/** Transitive type. */\ninterface InternalPublic {\n  /** Field doc. */\n  value: string;\n}\nexport type Exposed = InternalPublic;\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['InternalPublic', 'Exposed'] }],
    },
    {
      code: '/** Public class. */\nexport class Client {\n  /** Public prop. */\n  readonly name: string;\n  /** Constructor. */\n  constructor(/** Param prop. */ public readonly id: string) {\n    this.name = id;\n  }\n  /** Public method. */\n  close(): void {}\n}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['Client'] }],
    },
    {
      code: '/** Public enum. */\nexport enum Mode {\n  /** Fast mode. */\n  Fast = "fast",\n}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['Mode'] }],
    },
    {
      code: '/** Public defaults. */\nexport const DEFAULTS = {\n  /** Default port. */\n  port: 3000,\n} as const;\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['DEFAULTS'] }],
    },
    {
      code: '/** Public function. */\n// oxlint-disable-next-line no-unused-vars -- tested directive gap\nexport function run(): void {}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
    },
    {
      code: '/** Destructured public exports. */\nexport const { describe, beforeEach } = hooks;\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['describe', 'beforeEach'] }],
    },
    {
      code: "/** Re-exported default. */\nexport { mobile as default } from './engine.ts';\n",
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['default'] }],
    },
    {
      code: '/** Public arrow helper. */\nexport const read = (options: {\n  /** Kept elements. */\n  keep?: boolean;\n}): {\n  /** Returned count. */\n  count: number;\n} => ({ count: options.keep ? 1 : 0 });\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['read'] }],
    },
  ],
  invalid: [
    {
      code: '// narration\nconst x = 1;\n',
      output: 'const x = 1;\n',
      errors: [forbidden],
    },
    {
      code: 'const x = 1; // trailing\n',
      output: 'const x = 1;\n',
      errors: [forbidden],
    },
    {
      code: 'function f(a: number) {\n  return/*inline*/a;\n}\n',
      output: 'function f(a: number) {\n  return a;\n}\n',
      errors: [forbidden],
    },
    {
      code: 'function f() {\n  return /*\n  */ 1;\n}\n',
      output: 'function f() {\n  return \n 1;\n}\n',
      errors: [forbidden],
    },
    {
      code: 'if (code === 61 /* "=" */) {}\n',
      output: 'if (code === 61) {}\n',
      errors: [forbidden],
    },
    {
      code: '/** Internal JSDoc when disabled. */\nexport function run(): void {}\n',
      output: 'export function run(): void {}\n',
      errors: [forbiddenJsdoc],
    },
    {
      code: '/** Internal helper. */\nfunction helper(): void {}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
      errors: [forbiddenJsdoc],
    },
    {
      code: '/** Exported but not in public surface. */\nexport function internalExport(): void {}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
      errors: [forbiddenJsdoc],
    },
    {
      code: 'export class Client {\n  /** Private field. */\n  private secret = 1;\n  /** Hash private. */\n  #hidden = 2;\n}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['Client'] }],
      errors: [forbiddenJsdoc, forbiddenJsdoc],
    },
    {
      code: '/** File header. */\n/** Public function. */\nexport function run(): void {}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
      errors: [forbiddenJsdoc],
    },
    {
      code: 'export function run(): void {\n  /** Inside body. */\n  const x = 1;\n  void x;\n}\n',
      options: [{ allowPublicApiJsdoc: true, publicSymbols: ['run'] }],
      errors: [forbiddenJsdoc],
    },
  ],
});

tsxTester.run('e2e/no-comments (tsx)', noComments, {
  valid: ['export function View() {\n  return <div />;\n}\n'],
  invalid: [
    {
      code: 'export function View() {\n  return (\n    <div>\n      {/* explanatory jsx comment */}\n      <span />\n    </div>\n  );\n}\n',
      output: 'export function View() {\n  return (\n    <div>\n      <span />\n    </div>\n  );\n}\n',
      errors: [forbidden],
    },
  ],
});
