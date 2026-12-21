import { defineRule } from '@oxlint/plugins';

const MIN_REASON_LENGTH = 10;
const MIN_REASON_WORDS = 2;

const DIRECTIVE = /^(eslint|oxlint)-disable(-next-line|-line)?(?=\s|$)/u;
const DESCRIPTION_SEPARATOR = /\s-{2,}(?:\s|$)/u;

const FILLER = new Set([
  'bypass',
  'disable',
  'disabled',
  'eslint',
  'fine',
  'fix',
  'fixme',
  'hack',
  'ignore',
  'ignored',
  'intentional',
  'intentionally',
  'later',
  'lint',
  'me',
  'necessary',
  'needed',
  'ok',
  'okay',
  'oxlint',
  'required',
  'safe',
  'suppress',
  'temp',
  'temporary',
  'todo',
  'trust',
  'wip',
  'works',
]);

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'for',
  'here',
  'is',
  'it',
  'its',
  'just',
  'line',
  'next',
  'now',
  'of',
  'on',
  'or',
  'rule',
  'so',
  'that',
  'the',
  'this',
  'to',
  'we',
]);

interface Directive {
  keyword: 'eslint' | 'oxlint';
  suffix: string;
  rules: string[];
  reason: string;
}

function parseDirective(text: string): Directive | undefined {
  const match = DIRECTIVE.exec(text);
  if (match === null) return undefined;
  const keyword = match[1] === 'eslint' ? 'eslint' : 'oxlint';
  const rest = text.slice(match[0].length);
  const separator = DESCRIPTION_SEPARATOR.exec(rest);
  const ruleText = separator === null ? rest : rest.slice(0, separator.index);
  const reason = separator === null ? '' : rest.slice(separator.index + separator[0].length);
  return {
    keyword,
    suffix: match[2] ?? '',
    rules: ruleText
      .split(',')
      .map((rule) => rule.trim())
      .filter((rule) => rule !== ''),
    reason: reason.replaceAll(/\n\s*\*?/gu, ' ').replaceAll(/\s+/gu, ' ').trim(),
  };
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function isVague(reason: string, rules: readonly string[]): boolean {
  if (reason.length < MIN_REASON_LENGTH || words(reason).length < MIN_REASON_WORDS) return true;
  const ruleWords = new Set(rules.flatMap(words));
  return words(reason).every((word) => FILLER.has(word) || STOP_WORDS.has(word) || ruleWords.has(word));
}

export const requireDisableReason = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Require a concrete `-- <reason>` on every lint disable directive.' },
    messages: {
      preferOxlint: 'This repo lints with Oxlint. Write `oxlint-disable{{suffix}}` instead of `eslint-disable{{suffix}}`.',
      missingReason:
        'Add ` -- <reason>` after the rule name, saying why the code is right and the rule is wrong here, for example `// oxlint-disable-next-line no-control-regex -- matches the ESC byte terminals emit`.',
      vagueReason:
        'The reason "{{reason}}" does not say why the rule is wrong here. Name the concrete fact (an invariant, an external API, the case under test) in at least {{minWords}} words, or fix the code instead.',
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === 'Shebang') continue;
          const directive = parseDirective(comment.value.trim());
          if (directive === undefined) continue;
          if (directive.keyword === 'eslint') {
            context.report({ node: comment, messageId: 'preferOxlint', data: { suffix: directive.suffix } });
          }
          if (directive.reason === '') {
            context.report({ node: comment, messageId: 'missingReason' });
          } else if (isVague(directive.reason, directive.rules)) {
            context.report({
              node: comment,
              messageId: 'vagueReason',
              data: { reason: directive.reason, minWords: MIN_REASON_WORDS },
            });
          }
        }
      },
    };
  },
});
