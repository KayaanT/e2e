import { InvalidArgumentError } from 'commander';

export function parseList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

export function parseNames(noun: string): (value: string, previous?: string[]) => string[] {
  return (value, previous = []) => {
    const names = parseList(value);
    if (names.length === 0) throw new InvalidArgumentError(`must name at least one ${noun}`);
    return [...new Set([...previous, ...names])];
  };
}
