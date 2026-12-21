import picocolors from 'picocolors';
import { visibleWidth } from '../report/format.ts';
import { REPOSITORY_URL } from './docs-url.ts';
import { wordmarkBanner, type WordmarkStream } from './wordmark.ts';

const ESC = '\u001b';
const SHORT_URL = REPOSITORY_URL.replace(/^https:\/\//u, '');
const GRADIENT: readonly (readonly [number, number, number])[] = [
  [255, 214, 10],
  [255, 200, 0],
  [255, 186, 0],
  [252, 170, 0],
  [246, 154, 0],
  [238, 138, 0],
];

function styled(env: NodeJS.ProcessEnv): boolean {
  return picocolors.isColorSupported && env['TERM'] !== 'dumb';
}

function truecolor(env: NodeJS.ProcessEnv): boolean {
  return env['COLORTERM'] === 'truecolor' || env['COLORTERM'] === '24bit';
}

function colors(env: NodeJS.ProcessEnv): ReturnType<typeof picocolors.createColors> {
  return picocolors.createColors(styled(env));
}

function rgb(env: NodeJS.ProcessEnv, [r, g, b]: readonly [number, number, number]): (text: string) => string {
  if (!styled(env)) return (text) => text;
  return truecolor(env) ? (text) => `${ESC}[38;2;${r};${g};${b}m${text}${ESC}[39m` : colors(env).yellow;
}

function hyperlinks(env: NodeJS.ProcessEnv): boolean {
  return styled(env) && (process.platform !== 'win32' || env['WT_SESSION'] !== undefined);
}

function repositoryLink(env: NodeJS.ProcessEnv): string {
  const c = colors(env);
  const text = c.underline(c.cyan(SHORT_URL));
  return hyperlinks(env) ? `${ESC}]8;;${REPOSITORY_URL}${ESC}\\${text}${ESC}]8;;${ESC}\\` : text;
}

export function initStarStrip(columns: number | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const gold = rgb(env, GRADIENT[1]!);
  const c = colors(env);
  const line = `${gold('★')}  ${c.bold("You're all set!")}  Star e2e on GitHub ${c.dim('→')} ${repositoryLink(env)}`;
  const width = visibleWidth(line) + 4;
  if ((columns || 80) < width + 4) return `${line}\n\n`;
  const border = (left: string, right: string): string => `  ${gold(`${left}${'─'.repeat(width)}${right}`)}`;
  return [border('╭', '╮'), `  ${gold('│')}  ${line}  ${gold('│')}`, border('╰', '╯'), '', ''].join('\n');
}

export function updateStarLine(env: NodeJS.ProcessEnv = process.env): string {
  const gold = rgb(env, GRADIENT[1]!);
  const c = colors(env);
  return `\n${gold('★')} ${c.bold('Enjoying e2e?')} Star us on GitHub ${c.dim('→')} ${repositoryLink(env)}\n\n`;
}

export function upgradeCelebration(stream: WordmarkStream, version: string, env: NodeJS.ProcessEnv = process.env): string {
  const logo = wordmarkBanner(stream, (row, index) => rgb(env, GRADIENT[index] ?? GRADIENT.at(-1)!)(row));
  const gold = rgb(env, GRADIENT[1]!);
  const c = colors(env);
  return [
    '',
    ...(logo === '' ? [] : [logo]),
    `${gold('★')}  ${c.bold(`You're on e2e ${version}.`)} Enjoying it? Star us on GitHub ${c.dim('→')} ${repositoryLink(env)}`,
    '',
    '',
  ].join('\n');
}
