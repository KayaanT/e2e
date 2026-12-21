// Adapted from anti-slop (https://github.com/dmmulroy/anti-slop),
// Copyright (c) 2026 Dillon Mulroy, MIT License (see LICENSE-anti-slop).

import { defineRule, type ESTree } from '@oxlint/plugins';

type TypeAssertion = ESTree.TSAsExpression | ESTree.TSTypeAssertion;

function isTypeAssertion(node: ESTree.Node): node is TypeAssertion {
  return node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion';
}

function isWideType(type: ESTree.TSType | undefined): boolean {
  return type?.type === 'TSUnknownKeyword' || type?.type === 'TSAnyKeyword' || type?.type === 'TSObjectKeyword';
}

function unwrapWrappers(expression: ESTree.Expression): ESTree.Expression {
  let current = expression;
  while (current.type === 'ParenthesizedExpression' || current.type === 'TSNonNullExpression') {
    current = current.expression;
  }
  return current;
}

function isConstAssertion(node: TypeAssertion): boolean {
  const { typeAnnotation } = node;
  return typeAnnotation.type === 'TSTypeReference' && typeAnnotation.typeName.type === 'Identifier' && typeAnnotation.typeName.name === 'const';
}

function widenedTo(declarator: ESTree.VariableDeclarator): ESTree.TSType | undefined {
  if (declarator.id.type !== 'Identifier' || declarator.init === null) return undefined;
  const annotation = declarator.id.typeAnnotation?.typeAnnotation;
  if (annotation !== undefined) return isWideType(annotation) ? annotation : undefined;
  const init = unwrapWrappers(declarator.init);
  return isTypeAssertion(init) && isWideType(init.typeAnnotation) ? init.typeAnnotation : undefined;
}

function assertionOf(identifier: ESTree.Node): TypeAssertion | undefined {
  let current: ESTree.Node = identifier;
  let parent = current.parent;
  while (parent?.type === 'ParenthesizedExpression' || parent?.type === 'TSNonNullExpression') {
    current = parent;
    parent = parent.parent;
  }
  if (parent === null || parent === undefined || !isTypeAssertion(parent) || parent.expression !== current) return undefined;
  if (isConstAssertion(parent) || parent.typeAnnotation.type === 'TSUnknownKeyword') return undefined;
  return parent;
}

function isNarrowingRead(identifier: ESTree.Node): boolean {
  let current: ESTree.Node = identifier;
  let parent = current.parent;
  while (parent !== null && parent !== undefined) {
    if (
      (parent.type === 'IfStatement' ||
        parent.type === 'ConditionalExpression' ||
        parent.type === 'WhileStatement' ||
        parent.type === 'DoWhileStatement' ||
        parent.type === 'ForStatement') &&
      parent.test === current
    ) {
      return true;
    }
    if (parent.type === 'SwitchStatement' && parent.discriminant === current) return true;
    if (parent.type === 'LogicalExpression' && parent.left === current) return true;
    if (parent.type === 'BlockStatement' || parent.type === 'Program' || parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression') {
      return false;
    }
    current = parent;
    parent = parent.parent;
  }
  return false;
}

export const noWidenThenAssert = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Disallow widening a variable to `unknown`, `any`, or `object` and asserting it to a narrower type without a runtime check.' },
    messages: {
      widened:
        '`{{name}}` was widened to `{{wide}}` and is asserted before any runtime check, which is `as unknown as T` split over two lines. Keep the precise type, check the value (`typeof`, a type guard) before asserting, or parse it at its boundary.',
    },
  },
  createOnce(context) {
    return {
      VariableDeclarator(node) {
        const wideType = widenedTo(node);
        if (wideType === undefined) return;
        const [variable] = context.sourceCode.getDeclaredVariables(node);
        if (variable === undefined) return;
        if (variable.references.some((reference) => reference.isWrite() && !reference.init)) return;
        const wide = context.sourceCode.getText(wideType);
        const reads = variable.references.filter((reference) => reference.isRead());
        const assertions = reads.map((reference) => assertionOf(reference.identifier));
        const firstCheck = Math.min(
          ...reads
            .filter((reference, index) => assertions[index] === undefined && isNarrowingRead(reference.identifier))
            .map((reference) => reference.identifier.start),
        );
        for (const assertion of assertions) {
          if (assertion !== undefined && assertion.start < firstCheck) {
            context.report({ node: assertion, messageId: 'widened', data: { name: variable.name, wide } });
          }
        }
      },
    };
  },
});
