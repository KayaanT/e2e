import { describe, it } from 'node:test';
import { RuleTester } from 'oxlint/plugins-dev';
import { noWidenThenAssert } from './no-widen-then-assert.ts';

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });
const widened = { messageId: 'widened' };

tester.run('e2e/no-widen-then-assert', noWidenThenAssert, {
  valid: [
    'const value: unknown = JSON.parse(text);\nif (isUser(value)) use(value);',
    'const value = input;\nconst user = value as User;',
    'const value: unknown = input;\nconst again = value as unknown;',
    'const value = { id: 1 } as const;\nconst id = value as const;',
    'let value: unknown = input;\nvalue = other;\nconst user = value as User;',
    'const value: unknown = input;\n{ const value = admin; use(value as User); }',
    'const x: unknown = input;\nconst user = obj.x as User;',
    'function f(value: unknown) { return value as User; }',
    "const parsed: unknown = JSON.parse(raw);\nif (typeof parsed !== 'object' || parsed === null) return;\nconst { id } = parsed as Record<string, unknown>;",
    "const payload: unknown = JSON.parse(text);\nconst record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : undefined;",
    "const holder: object = Object(current);\nif (!(key in holder)) return;\nconst next = (holder as Record<string, unknown>)[key];",
    'const [value]: unknown[] = input;\nconst user = value as User;',
  ],
  invalid: [
    { code: 'const value: unknown = input;\nconst user = value as User;', errors: [widened] },
    { code: 'const value: unknown = input;\nconst user = <User>(value);', errors: [widened] },
    { code: 'const value: any = input;\nconst user = value as User;', errors: [widened] },
    { code: 'const value: object = input;\nconst user = value as User;', errors: [widened] },
    { code: 'const value = input as unknown;\nconst user = value as User;', errors: [widened] },
    { code: 'const value: unknown = JSON.parse(raw);\nconsole.log(value);\nconst user = value as User;', errors: [widened] },
    { code: 'const value: unknown = JSON.parse(raw);\nconsole.debug(typeof value);\nconst user = value as User;', errors: [widened] },
    { code: 'const value: unknown = input;\nconst user = value! as User;', errors: [widened] },
    {
      code: "const value: unknown = input;\nconst length = (value as { length?: unknown }).length;\nif (typeof value === 'string') use(length);",
      errors: [widened],
    },
    {
      code: 'const value: unknown = input;\nconst a = value as User;\nconst b = value as Admin;',
      errors: [widened, widened],
    },
  ],
});
