import { relative } from 'node:path';
import { defineRule, type ESTree, type FixFn, type SourceCode } from '@oxlint/plugins';
import { extractPublicSurface } from '../public-api/dts.ts';

type RuleOption = { allowPublicApiJsdoc?: boolean; publicSymbols?: readonly string[] };

const DIRECTIVE = /^(?:(?:oxlint|eslint)-(?:disable(?:-next-line|-line)?|enable)|@ts-(?:expect-error|ignore|nocheck))(?=\s|$|:)/u;
const LICENSE = /(?:SPDX-License-Identifier:|Copyright\s+(?:\(c\)|©|\d{4}|[A-Z])|Licensed under\b)/iu;
const WORD_CHAR = /[A-Za-z0-9_$]/u;

const surfaceCache = new Map<string, Map<string, Set<string>>>();

function getPublicSymbolsByFile(cwd: string): Map<string, Set<string>> {
  const cached = surfaceCache.get(cwd);
  if (cached !== undefined) return cached;
  const byFile = new Map<string, Set<string>>();
  for (const key of extractPublicSurface(cwd).keys()) {
    const separator = key.indexOf('::');
    if (separator === -1) continue;
    const dtsRel = key.slice(0, separator);
    const symbol = key.slice(separator + 2);
    if (symbol === '__exports__' || symbol.startsWith('import ')) continue;
    const srcRel = dtsRel.replace('/dist/', '/src/').replace(/\.d\.ts$/u, '.ts');
    let symbols = byFile.get(srcRel);
    if (symbols === undefined) {
      symbols = new Set();
      byFile.set(srcRel, symbols);
    }
    symbols.add(symbol);
  }
  surfaceCache.set(cwd, byFile);
  return byFile;
}

function isDirective(comment: ESTree.Comment): boolean {
  return DIRECTIVE.test(comment.value.trim());
}

function collectLicenseHeaderComments(comments: readonly ESTree.Comment[], sourceCode: SourceCode): Set<ESTree.Comment> {
  const allowed = new Set<ESTree.Comment>();
  const startIndex = comments[0]?.type === 'Shebang' ? 1 : 0;
  const first = comments[startIndex];
  if (first === undefined) return allowed;
  const firstCodeToken = sourceCode.getFirstToken(sourceCode.ast);
  if (firstCodeToken !== null && first.range[0] > firstCodeToken.range[0]) return allowed;

  const headerBlock: ESTree.Comment[] = [first];
  for (let i = startIndex + 1; i < comments.length; i++) {
    const prev = headerBlock[headerBlock.length - 1]!;
    const current = comments[i]!;
    if (firstCodeToken !== null && current.range[0] > firstCodeToken.range[0]) break;
    if (prev.type !== 'Line' || current.type !== 'Line') break;
    const between = sourceCode.text.slice(prev.range[1], current.range[0]);
    if (!/^\r?\n[ \t]*$/u.test(between)) break;
    headerBlock.push(current);
  }

  const combined = headerBlock.map((comment) => comment.value).join('\n');
  if (LICENSE.test(combined)) {
    for (const comment of headerBlock) allowed.add(comment);
  }
  return allowed;
}

function isJsdoc(comment: ESTree.Comment): boolean {
  return comment.type === 'Block' && comment.value.startsWith('*') && !comment.value.startsWith('**');
}

function collectTypeTargets(node: ESTree.Node | null | undefined, targets: Set<number>): void {
  if (node === null || node === undefined) return;
  switch (node.type) {
    case 'TSTypeAnnotation':
      collectTypeTargets(node.typeAnnotation, targets);
      return;
    case 'TSTypeLiteral':
      for (const member of node.members) {
        targets.add(member.range[0]);
        collectMemberTypeTargets(member, targets);
      }
      return;
    case 'TSUnionType':
    case 'TSIntersectionType':
      for (const item of node.types) collectTypeTargets(item, targets);
      return;
    case 'TSArrayType':
      collectTypeTargets(node.elementType, targets);
      return;
    case 'TSParenthesizedType':
    case 'TSOptionalType':
    case 'TSRestType':
      collectTypeTargets(node.typeAnnotation, targets);
      return;
    case 'TSTypeOperator':
      collectTypeTargets(node.typeAnnotation, targets);
      return;
    case 'TSTupleType':
      for (const element of node.elementTypes) collectTypeTargets(element, targets);
      return;
    case 'TSNamedTupleMember':
      collectTypeTargets(node.elementType, targets);
      return;
    case 'TSTypeReference':
      if (node.typeArguments !== null && node.typeArguments !== undefined) {
        for (const arg of node.typeArguments.params) collectTypeTargets(arg, targets);
      }
      return;
    case 'TSConditionalType':
      collectTypeTargets(node.checkType, targets);
      collectTypeTargets(node.extendsType, targets);
      collectTypeTargets(node.trueType, targets);
      collectTypeTargets(node.falseType, targets);
      return;
    case 'TSMappedType':
      collectTypeTargets(node.typeAnnotation, targets);
      return;
    case 'TSFunctionType':
    case 'TSConstructorType':
      for (const param of node.params) collectParamTypeTargets(param, targets);
      collectTypeTargets(node.returnType, targets);
      return;
    case 'TSIndexedAccessType':
      collectTypeTargets(node.objectType, targets);
      collectTypeTargets(node.indexType, targets);
      return;
    default:
      return;
  }
}

function collectParamTypeTargets(param: ESTree.ParamPattern, targets: Set<number>): void {
  if (param.type === 'TSParameterProperty') {
    collectParamTypeTargets(param.parameter, targets);
    return;
  }
  if (param.type === 'AssignmentPattern') {
    collectParamTypeTargets(param.left, targets);
    return;
  }
  if ('typeAnnotation' in param && param.typeAnnotation !== null && param.typeAnnotation !== undefined) {
    collectTypeTargets(param.typeAnnotation, targets);
  }
}

function collectMemberTypeTargets(member: ESTree.TSSignature, targets: Set<number>): void {
  switch (member.type) {
    case 'TSPropertySignature':
    case 'TSIndexSignature':
      collectTypeTargets(member.typeAnnotation, targets);
      return;
    case 'TSMethodSignature':
    case 'TSCallSignatureDeclaration':
    case 'TSConstructSignatureDeclaration':
      for (const param of member.params) collectParamTypeTargets(param, targets);
      collectTypeTargets(member.returnType, targets);
      return;
    default:
      return;
  }
}

function collectInitializerTargets(expression: ESTree.Expression | null | undefined, targets: Set<number>): void {
  if (expression === null || expression === undefined) return;
  if (expression.type === 'TSAsExpression' || expression.type === 'TSSatisfiesExpression' || expression.type === 'ParenthesizedExpression') {
    collectInitializerTargets(expression.expression, targets);
    return;
  }
  if (expression.type === 'ArrowFunctionExpression' || expression.type === 'FunctionExpression') {
    for (const param of expression.params) collectParamTypeTargets(param, targets);
    collectTypeTargets(expression.returnType, targets);
    return;
  }
  if (expression.type !== 'ObjectExpression') return;
  for (const property of expression.properties) {
    if (property.type !== 'Property') continue;
    targets.add(property.range[0]);
    if (property.value.type === 'ObjectExpression' || property.value.type === 'TSAsExpression' || property.value.type === 'TSSatisfiesExpression') {
      collectInitializerTargets(property.value, targets);
    }
  }
}

function collectClassTargets(body: ESTree.ClassBody, targets: Set<number>): void {
  for (const element of body.body) {
    if (element.type === 'StaticBlock') continue;
    if ('accessibility' in element && element.accessibility === 'private') continue;
    if ('key' in element && element.key.type === 'PrivateIdentifier') continue;
    targets.add(element.range[0]);
    if (element.type === 'PropertyDefinition' || element.type === 'TSAbstractPropertyDefinition' || element.type === 'AccessorProperty') {
      collectTypeTargets(element.typeAnnotation, targets);
    } else if (element.type === 'TSIndexSignature') {
      collectTypeTargets(element.typeAnnotation, targets);
    } else if (element.type === 'MethodDefinition' || element.type === 'TSAbstractMethodDefinition') {
      for (const param of element.value.params) {
        if (element.kind === 'constructor' && param.type === 'TSParameterProperty' && param.accessibility !== 'private') {
          targets.add(param.range[0]);
        }
        collectParamTypeTargets(param, targets);
      }
      collectTypeTargets(element.value.returnType, targets);
    }
  }
}

function collectBoundNames(pattern: ESTree.Node): string[] {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap((prop) =>
        prop.type === 'RestElement' ? collectBoundNames(prop.argument) : collectBoundNames(prop.value),
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap((el) => (el === null ? [] : collectBoundNames(el)));
    case 'AssignmentPattern':
      return collectBoundNames(pattern.left);
    case 'RestElement':
      return collectBoundNames(pattern.argument);
    default:
      return [];
  }
}

function exportedSpecifierName(specifier: ESTree.ExportSpecifier): string {
  return specifier.exported.type === 'Identifier' ? specifier.exported.name : specifier.exported.value;
}

function moduleDeclarationName(id: ESTree.TSModuleDeclaration['id']): string | undefined {
  if (id.type === 'Identifier') return id.name;
  if (id.type === 'Literal') return id.value;
  return undefined;
}

function collectDeclarationTargets(
  declaration: ESTree.Declaration | ESTree.ExportDefaultDeclaration['declaration'],
  anchor: number,
  publicSymbols: ReadonlySet<string>,
  targets: Set<number>,
  forceInclude = false,
): void {
  switch (declaration.type) {
    case 'FunctionDeclaration':
    case 'TSDeclareFunction': {
      const name = declaration.id?.name;
      if (!forceInclude && (name === undefined || !publicSymbols.has(name))) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      for (const param of declaration.params) collectParamTypeTargets(param, targets);
      collectTypeTargets(declaration.returnType, targets);
      return;
    }
    case 'ClassDeclaration': {
      const name = declaration.id?.name;
      if (!forceInclude && (name === undefined || !publicSymbols.has(name))) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      collectClassTargets(declaration.body, targets);
      return;
    }
    case 'TSInterfaceDeclaration': {
      if (!forceInclude && !publicSymbols.has(declaration.id.name)) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      for (const member of declaration.body.body) {
        targets.add(member.range[0]);
        collectMemberTypeTargets(member, targets);
      }
      return;
    }
    case 'TSTypeAliasDeclaration': {
      if (!forceInclude && !publicSymbols.has(declaration.id.name)) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      collectTypeTargets(declaration.typeAnnotation, targets);
      return;
    }
    case 'TSEnumDeclaration': {
      if (!forceInclude && !publicSymbols.has(declaration.id.name)) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      for (const member of declaration.body.members) targets.add(member.range[0]);
      return;
    }
    case 'VariableDeclaration': {
      let matched = forceInclude;
      for (const declarator of declaration.declarations) {
        const names = collectBoundNames(declarator.id);
        if (forceInclude || names.some((name) => publicSymbols.has(name))) {
          matched = true;
          if ('typeAnnotation' in declarator.id) {
            collectTypeTargets(declarator.id.typeAnnotation, targets);
          }
          collectInitializerTargets(declarator.init, targets);
        }
      }
      if (matched) {
        targets.add(anchor);
        targets.add(declaration.range[0]);
      }
      return;
    }
    case 'TSModuleDeclaration': {
      const name = moduleDeclarationName(declaration.id);
      if (!forceInclude && (name === undefined || !publicSymbols.has(name))) return;
      targets.add(anchor);
      targets.add(declaration.range[0]);
      return;
    }
    default:
      if (forceInclude) {
        targets.add(anchor);
        if (
          declaration.type === 'ObjectExpression' ||
          declaration.type === 'ArrowFunctionExpression' ||
          declaration.type === 'FunctionExpression' ||
          declaration.type === 'TSAsExpression' ||
          declaration.type === 'TSSatisfiesExpression'
        ) {
          collectInitializerTargets(declaration, targets);
        }
      }
      return;
  }
}

function collectPublicJsdocTargets(program: ESTree.Program, publicSymbols: ReadonlySet<string>): Set<number> {
  const targets = new Set<number>();
  if (publicSymbols.size === 0) return targets;
  for (const statement of program.body) {
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration !== null) {
        collectDeclarationTargets(statement.declaration, statement.range[0], publicSymbols, targets);
      } else if (statement.specifiers.some((specifier) => publicSymbols.has(exportedSpecifierName(specifier)))) {
        targets.add(statement.range[0]);
      }
    } else if (statement.type === 'ExportDefaultDeclaration') {
      collectDeclarationTargets(statement.declaration, statement.range[0], publicSymbols, targets, publicSymbols.has('default'));
    } else if (
      statement.type === 'FunctionDeclaration' ||
      statement.type === 'TSDeclareFunction' ||
      statement.type === 'ClassDeclaration' ||
      statement.type === 'TSInterfaceDeclaration' ||
      statement.type === 'TSTypeAliasDeclaration' ||
      statement.type === 'TSEnumDeclaration' ||
      statement.type === 'VariableDeclaration' ||
      statement.type === 'TSModuleDeclaration'
    ) {
      collectDeclarationTargets(statement, statement.range[0], publicSymbols, targets);
    }
  }
  return targets;
}

function isAttachedPublicJsdoc(comment: ESTree.Comment, sourceCode: SourceCode, allowedTargets: ReadonlySet<number>): boolean {
  if (!isJsdoc(comment) || allowedTargets.size === 0) return false;
  let next = sourceCode.getTokenAfter(comment, { includeComments: true });
  while (next !== null && (next.type === 'Line' || next.type === 'Block')) {
    if (!isDirective(next)) return false;
    next = sourceCode.getTokenAfter(next, { includeComments: true });
  }
  return next !== null && allowedTargets.has(next.range[0]);
}

function findRemovalRange(text: string, start: number, end: number): { range: [number, number]; replacement: string } {
  let lineStart = start;
  while (lineStart > 0 && (text[lineStart - 1] === ' ' || text[lineStart - 1] === '\t')) lineStart--;
  const atLineStart = lineStart === 0 || text[lineStart - 1] === '\n' || text[lineStart - 1] === '\r';

  let lineEnd = end;
  while (lineEnd < text.length && (text[lineEnd] === ' ' || text[lineEnd] === '\t')) lineEnd++;
  const atLineEnd = lineEnd === text.length || text[lineEnd] === '\n' || text[lineEnd] === '\r';

  if (atLineStart && atLineEnd) {
    if (text[lineEnd] === '\r' && text[lineEnd + 1] === '\n') lineEnd += 2;
    else if (text[lineEnd] === '\n') lineEnd += 1;
    else if (lineStart > 0 && text[lineStart - 1] === '\n') {
      lineStart -= 1;
      if (lineStart > 0 && text[lineStart - 1] === '\r') lineStart -= 1;
    }
    if (lineStart === 0) {
      while (lineEnd < text.length) {
        let next = lineEnd;
        while (next < text.length && (text[next] === ' ' || text[next] === '\t')) next++;
        if (text[next] === '\r' && text[next + 1] === '\n') lineEnd = next + 2;
        else if (text[next] === '\n') lineEnd = next + 1;
        else break;
      }
    }
    return { range: [lineStart, lineEnd], replacement: '' };
  }

  if (atLineEnd) {
    return { range: [lineStart, lineEnd], replacement: '' };
  }

  if (text.slice(start, end).includes('\n')) {
    return { range: [start, end], replacement: '\n' };
  }

  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  if (
    before !== undefined &&
    after !== undefined &&
    ((WORD_CHAR.test(before) && WORD_CHAR.test(after)) || (before === after && (before === '+' || before === '-' || before === '/')))
  ) {
    return { range: [start, end], replacement: ' ' };
  }

  if (before === ' ' && (after === ' ' || after === ')' || after === ']' || after === ',' || after === ';')) {
    return { range: [start - 1, end], replacement: '' };
  }

  return { range: [start, end], replacement: '' };
}

function createFix(comment: ESTree.Comment, sourceCode: SourceCode): FixFn {
  return (fixer) => {
    const enclosing = sourceCode.getNodeByRangeIndex(comment.range[0]);
    if (enclosing?.type === 'JSXEmptyExpression' && enclosing.parent.type === 'JSXExpressionContainer') {
      const container = enclosing.parent;
      const inside = sourceCode.getCommentsInside(container);
      if (inside.length === 1 && inside[0] === comment) {
        const removal = findRemovalRange(sourceCode.text, container.range[0], container.range[1]);
        return fixer.replaceTextRange(removal.range, removal.replacement);
      }
    }
    const removal = findRemovalRange(sourceCode.text, comment.range[0], comment.range[1]);
    return fixer.replaceTextRange(removal.range, removal.replacement);
  };
}

export const noComments = defineRule({
  meta: {
    type: 'problem',
    fixable: 'code',
    schema: [
      {
        type: 'object',
        properties: {
          allowPublicApiJsdoc: { type: 'boolean' },
          publicSymbols: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    docs: { description: 'Disallow code comments except directives, license headers, and public API JSDoc.' },
    messages: {
      forbidden:
        'Comments are banned. Express intent through names, types, or code structure rather than prose.',
      forbiddenJsdoc:
        'JSDoc is allowed only on published public API declarations in packages/*/src/**. Remove internal JSDoc (or run `pnpm build` first if you just added a new public export).',
    },
  },
  createOnce(context) {
    return {
      Program(node) {
        const options = context.options[0] as RuleOption | undefined;
        const allowPublicApiJsdoc = options?.allowPublicApiJsdoc === true;
        let allowedTargets: Set<number> = new Set();

        if (allowPublicApiJsdoc) {
          let symbols: ReadonlySet<string> | undefined;
          if (options?.publicSymbols !== undefined) {
            symbols = new Set(options.publicSymbols);
          } else {
            const relFile = relative(context.cwd, context.filename).split('\\').join('/');
            symbols = getPublicSymbolsByFile(context.cwd).get(relFile);
          }
          if (symbols !== undefined && symbols.size > 0) {
            allowedTargets = collectPublicJsdocTargets(node, symbols);
          }
        }

        const comments = context.sourceCode.getAllComments();
        const licenseHeaders = collectLicenseHeaderComments(comments, context.sourceCode);
        for (const comment of comments) {
          if (comment.type === 'Shebang') continue;
          if (isDirective(comment)) continue;
          if (licenseHeaders.has(comment)) continue;
          if (allowPublicApiJsdoc && isAttachedPublicJsdoc(comment, context.sourceCode, allowedTargets)) continue;

          const jsdoc = isJsdoc(comment);
          context.report({
            node: comment,
            messageId: jsdoc ? 'forbiddenJsdoc' : 'forbidden',
            ...(jsdoc && allowPublicApiJsdoc ? {} : { fix: createFix(comment, context.sourceCode) }),
          });
        }
      },
    };
  },
});
