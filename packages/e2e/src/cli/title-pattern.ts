export function compileTitlePattern(value: string): RegExp {
  const slashed = /^\/(.*)\/([a-z]*)$/su.exec(value);
  const [source, flags] = slashed === null ? [value, ''] : [slashed[1]!, slashed[2]!];
  if (source === '') throw new Error('must be a regular expression');
  try {
    return new RegExp(source, flags);
  } catch (cause) {
    throw new Error(`must be a regular expression: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export function titlePatternText(pattern: RegExp): string {
  return pattern.flags === '' && pattern.source.trim() === pattern.source ? pattern.source : String(pattern);
}
