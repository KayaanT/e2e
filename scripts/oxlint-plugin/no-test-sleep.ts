import { defineRule, type ESTree, type SourceCode, type Variable } from '@oxlint/plugins';

type Callback = ESTree.Function | ESTree.ArrowFunctionExpression;
type TimerImport = 'setTimeout' | 'scheduler' | 'namespace';

const TIMERS_PROMISES = new Set(['node:timers/promises', 'timers/promises']);

type TimerImports = Map<ESTree.Node, TimerImport>;

function isCallback(node: ESTree.Node | undefined): node is Callback {
  return node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
}

function propertyName(node: ESTree.Node): string | undefined {
  if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return undefined;
  return node.property.name;
}

function isSetTimeout(callee: ESTree.Node): boolean {
  if (callee.type === 'Identifier') return callee.name === 'setTimeout';
  return (
    propertyName(callee) === 'setTimeout' &&
    callee.type === 'MemberExpression' &&
    callee.object.type === 'Identifier' &&
    (callee.object.name === 'globalThis' || callee.object.name === 'window')
  );
}

function unwrapTimer(expression: ESTree.Expression): ESTree.Expression {
  let current = expression;
  while (true) {
    if (current.type === 'ParenthesizedExpression') current = current.expression;
    else if (current.type === 'AssignmentExpression') current = current.right;
    else if (current.type === 'UnaryExpression' && current.operator === 'void') current = current.argument;
    else if (current.type === 'CallExpression' && propertyName(current.callee) === 'unref' && current.callee.type === 'MemberExpression') {
      current = current.callee.object;
    } else return current;
  }
}

function topLevelExpressions(fn: Callback): ESTree.Expression[] {
  const body = fn.body;
  if (body === null) return [];
  if (body.type !== 'BlockStatement') return [body];
  return body.body.flatMap((statement): ESTree.Expression[] => {
    if (statement.type === 'ExpressionStatement') return [statement.expression];
    if (statement.type === 'ReturnStatement') return statement.argument ? [statement.argument] : [];
    if (statement.type === 'VariableDeclaration') return statement.declarations.flatMap((declarator) => (declarator.init ? [declarator.init] : []));
    return [];
  });
}

function resolvesWith(handler: ESTree.Node | undefined, resolve: Variable): boolean {
  const isResolver = (node: ESTree.Node | undefined) => resolve.references.some(({ identifier }) => identifier === node);
  if (!isCallback(handler)) return isResolver(handler);
  return topLevelExpressions(handler).some((expression) => expression.type === 'CallExpression' && isResolver(expression.callee));
}

function isZeroDelay(delay: ESTree.Node | undefined): boolean {
  if (delay === undefined) return true;
  if (delay.type === 'UnaryExpression' && (delay.operator === '+' || delay.operator === '-')) delay = delay.argument;
  return delay.type === 'Literal' && delay.value === 0;
}

function isSleepExecutor(executor: Callback, sourceCode: SourceCode): boolean {
  const param = executor.params[0];
  if (param?.type !== 'Identifier') return false;
  const resolve = sourceCode.getScope(executor).set.get(param.name);
  if (!resolve) return false;
  const timers = topLevelExpressions(executor)
    .map(unwrapTimer)
    .filter(
      (timer): timer is ESTree.CallExpression =>
        timer.type === 'CallExpression' &&
        isSetTimeout(timer.callee) &&
        resolvesWith(timer.arguments[0], resolve) &&
        !isZeroDelay(timer.arguments[1]),
    );
  if (timers.length === 0) return false;
  return resolve.references.every(({ identifier }) => timers.some((timer) => timer.range[0] <= identifier.range[0] && identifier.range[1] <= timer.range[1]));
}

function collectTimerImports(program: ESTree.Program, sourceCode: SourceCode): TimerImports {
  const imports: TimerImports = new Map();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || !TIMERS_PROMISES.has(statement.source.value)) continue;
    for (const specifier of statement.specifiers) {
      let kind: TimerImport = 'namespace';
      if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
        if (imported !== 'setTimeout' && imported !== 'scheduler') continue;
        kind = imported;
      }
      const [binding] = sourceCode.getDeclaredVariables(specifier);
      if (!binding) continue;
      for (const { identifier } of binding.references) imports.set(identifier, kind);
    }
  }
  return imports;
}

function isScheduler(node: ESTree.Node, imports: TimerImports): boolean {
  if (imports.get(node) === 'scheduler') return true;
  return node.type === 'MemberExpression' && propertyName(node) === 'scheduler' && imports.get(node.object) === 'namespace';
}

function isPromiseTimer(callee: ESTree.Node, imports: TimerImports): boolean {
  if (imports.get(callee) === 'setTimeout') return true;
  if (callee.type !== 'MemberExpression') return false;
  const name = propertyName(callee);
  if (name === 'wait') return isScheduler(callee.object, imports);
  return name === 'setTimeout' && imports.get(callee.object) === 'namespace';
}

export const noTestSleep = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Disallow wall-clock sleeps as synchronization in tests.' },
    messages: {
      sleep:
        'Do not sleep in tests. Wait on the event or condition with `vi.waitFor`, `expect.poll`, or a promise the code resolves, or use `vi.useFakeTimers()`. For a deliberate negative wait, a timer-contract test, a fake-timer-driven delay, or a fake modeling a slow dependency, add `// oxlint-disable-next-line e2e/no-test-sleep -- <reason>`.',
    },
  },
  createOnce(context) {
    let imports: TimerImports = new Map();
    return {
      Program(node) {
        imports = collectTimerImports(node, context.sourceCode);
      },
      CallExpression(node) {
        if (isPromiseTimer(node.callee, imports) && !isZeroDelay(node.arguments[0])) {
          context.report({ node, messageId: 'sleep' });
        }
      },
      NewExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'Promise') return;
        const executor = node.arguments[0];
        if (isCallback(executor) && isSleepExecutor(executor, context.sourceCode)) context.report({ node, messageId: 'sleep' });
      },
    };
  },
});
