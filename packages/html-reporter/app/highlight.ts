const KINDS = ['comment', 'string', 'keyword', 'number'] as const;

export type TokenKind = (typeof KINDS)[number];

export interface Token {
  readonly text: string;
  readonly kind: TokenKind | undefined;
}

const KEYWORDS =
  'as|async|await|break|case|catch|class|const|continue|default|do|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|of|return|satisfies|static|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield';

const PATTERN = new RegExp(
  [
    /(\/\/.*|\/\*.*?(?:\*\/|$))/u,
    /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/u,
    new RegExp(String.raw`((?<![.\w$])(?:${KEYWORDS})(?![\w$]))`, 'u'),
    /((?<![.\w$])\d[\w.]*)/u,
  ]
    .map((part) => part.source)
    .join('|'),
  'gu',
);

export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of line.matchAll(PATTERN)) {
    if (match.index > end) tokens.push({ text: line.slice(end, match.index), kind: undefined });
    tokens.push({ text: match[0], kind: KINDS[match.slice(1).findIndex((group) => group !== undefined)] });
    end = match.index + match[0].length;
  }
  if (end < line.length) tokens.push({ text: line.slice(end), kind: undefined });
  return tokens;
}
