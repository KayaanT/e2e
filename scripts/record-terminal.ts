import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { commandTape, keysTape, shellLine, type TapeOptions } from './record-terminal/tape.ts';

const FORMATS = new Set(['.mp4', '.webm', '.gif']);

function fail(message: string): never {
  process.stderr.write(`record-terminal: ${message}\n`);
  process.exit(2);
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string', default: 'recording.mp4' },
        cwd: { type: 'string', default: process.cwd() },
        timeout: { type: 'string', default: '120' },
        hold: { type: 'string', default: '2' },
        width: { type: 'string', default: '1280' },
        height: { type: 'string', default: '720' },
        'font-size': { type: 'string', default: '15' },
        tape: { type: 'string' },
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

const { values: options, positionals } = parse();

function integer(name: 'timeout' | 'hold' | 'width' | 'height' | 'font-size'): number {
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < 1) fail(`--${name} must be a positive integer`);
  return value;
}

const out = path.resolve(options.out);
if (!FORMATS.has(path.extname(out))) fail(`--out must end in ${[...FORMATS].join(', ')}`);
const cwd = path.resolve(options.cwd);
if (!existsSync(cwd)) fail(`--cwd ${cwd} does not exist`);
if ((options.tape === undefined) === (positionals.length === 0)) fail('pass one of: a command after --, or --tape <file>');

const timeout = integer('timeout');
const scratch = mkdtempSync(path.join(os.tmpdir(), 'record-terminal-'));
const recorded = path.join(scratch, `recording${path.extname(out)}`);
const shared: TapeOptions = {
  out: recorded,
  width: integer('width'),
  height: integer('height'),
  fontSize: integer('font-size'),
  hold: integer('hold'),
};

function abort(message: string): never {
  rmSync(scratch, { recursive: true, force: true });
  fail(message);
}

function buildTape(): string {
  try {
    return options.tape === undefined
      ? commandTape({ ...shared, command: shellLine(positionals), timeout })
      : keysTape(shared, readFileSync(path.resolve(options.tape), 'utf8'));
  } catch (error) {
    abort(error instanceof Error ? error.message : String(error));
  }
}

const tapeFile = path.join(scratch, 'recording.tape');
writeFileSync(tapeFile, buildTape());

const run = spawnSync('vhs', ['--quiet', tapeFile], {
  cwd,
  stdio: ['ignore', 'inherit', 'pipe'],
  encoding: 'utf8',
  timeout: (timeout + shared.hold + 60) * 1000,
});
if (run.error !== undefined && 'code' in run.error && run.error.code === 'ENOENT') {
  abort('vhs is not on PATH. Install it with `brew install vhs`, or run this under `nix shell nixpkgs#vhs -c`.');
}
if (run.status !== 0 || !existsSync(recorded)) abort(`vhs failed${run.error ? `: ${run.error.message}` : ''}\n${run.stderr}`);

mkdirSync(path.dirname(out), { recursive: true });
copyFileSync(recorded, out);
rmSync(scratch, { recursive: true, force: true });

process.stdout.write(`${out} (${Math.ceil(statSync(out).size / 1024)} kB)\n`);
