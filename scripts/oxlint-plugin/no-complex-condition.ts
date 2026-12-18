import { defineRule, type ESTree } from '@oxlint/plugins';

const MIXED_LIMIT = 4;
const SAME_OP_LIMIT = 6;

interface ConditionStats {
  count: number;
  hasAnd: boolean;
  hasOr: boolean;
}

/** Counts `&&` and `||` operators directly participating in a boolean condition. */
function analyzeCondition(node: ESTree.Expression): ConditionStats {
  const stats: ConditionStats = { count: 0, hasAnd: false, hasOr: false };
  const visit = (expr: ESTree.Expression): void => {
    if (expr.type === 'ParenthesizedExpression') {
      visit(expr.expression);
      return;
    }
    if (expr.type === 'UnaryExpression' && expr.operator === '!') {
      visit(expr.argument);
      return;
    }
    if (expr.type === 'LogicalExpression' && (expr.operator === '&&' || expr.operator === '||')) {
      stats.count += 1;
      if (expr.operator === '&&') stats.hasAnd = true;
      else stats.hasOr = true;
      visit(expr.left);
      visit(expr.right);
    }
  };
  visit(node);
  return stats;
}

/**
 * Rejects dense compound boolean conditions inside `if`, `while`, `do...while`,
 * and ternary tests, pushing authors to extract named predicates so branches
 * read cleanly at a glance.
 */
export const noComplexCondition = defineRule({
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow dense compound boolean conditions in control-flow tests.' },
    messages: {
      complex:
        'Condition has {{count}} logical operators{{mixed}}. Extract named boolean variables or a helper predicate so the branch reads cleanly.',
    },
  },
  createOnce(context) {
    const check = (test: ESTree.Expression | null) => {
      if (test === null) return;
      const stats = analyzeCondition(test);
      const mixed = stats.hasAnd && stats.hasOr;
      if ((mixed && stats.count >= MIXED_LIMIT) || stats.count >= SAME_OP_LIMIT) {
        context.report({
          node: test,
          messageId: 'complex',
          data: { count: String(stats.count), mixed: mixed ? ' mixing && and ||' : '' },
        });
      }
    };
    return {
      IfStatement(node) {
        check(node.test);
      },
      WhileStatement(node) {
        check(node.test);
      },
      DoWhileStatement(node) {
        check(node.test);
      },
      ConditionalExpression(node) {
        check(node.test);
      },
    };
  },
});
