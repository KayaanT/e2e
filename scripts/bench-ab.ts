import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compareSamples, SUITE } from './bench-ab/compare.ts';
import { renderMarkdown } from './bench-ab/markdown.ts';
import { sampleFromReport, type ReportDocument, type Sample } from './bench-ab/sample.ts';
import { seededRandom } from './bench-ab/stats.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const { values: options, positionals: forwarded } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string', default: 'origin/main' },
    suite: { type: 'string', default: 'web-benchmark' },
    config: { type: 'string' },
    workers: { type: 'string', default: '1' },
    threshold: { type: 'string', default: '5' },
    floor: { type: 'string', default: '10' },
    'min-pairs': { type: 'string', default: '6' },
    'max-pairs': { type: 'string', default: '20' },
    batch: { type: 'string', default: '2' },
    warmup: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '30' },
    seed: { type: 'string', default: '1' },
    out: { type: 'string' },
    'no-build': { type: 'boolean', default: false },
    'rebuild-base': { type: 'boolean', default: false },
  },
});

function integer(name: keyof typeof options, min = 1): number {
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < min) fail(`--${name} must be an integer of at least ${min}`);
  return value;
}

function fail(message: string): never {
  process.stderr.write(`bench-ab: ${message}\n`);
  process.exit(2);
}

function log(message: string): void {
  process.stderr.write(`bench-ab: ${message}\n`);
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
}

function build(cwd: string, command: string, args: string[]): void {
  try {
    execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (error) {
    const output = error as { stdout?: string; stderr?: string };
    fail(`${command} ${args.join(' ')} failed in ${cwd}\n${(output.stdout ?? '').slice(-4000)}${(output.stderr ?? '').slice(-4000)}`);
  }
}

function buildCheckout(root: string, suite: string): void {
  build(root, 'pnpm', ['run', 'build']);
  const manifest = JSON.parse(readFileSync(path.join(root, 'apps', suite, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  if (manifest.scripts?.['build'] !== undefined) build(path.join(root, 'apps', suite), 'pnpm', ['run', 'build']);
}

function baseCheckout(sha: string, suite: string): string {
  const root = path.join(os.tmpdir(), 'e2e-bench-ab', sha);
  const marker = path.join(root, '.bench-ab-built');
  if (!existsSync(root)) {
    log(`adding worktree ${root}`);
    git('worktree', 'add', '--detach', root, sha);
  }
  if (options['rebuild-base'] || !existsSync(marker) || readFileSync(marker, 'utf8') !== suite) {
    log(`installing and building base ${sha.slice(0, 8)}`);
    build(root, 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline']);
    buildCheckout(root, suite);
    writeFileSync(marker, suite);
  }
  return root;
}

function suiteDigest(appDir: string): string {
  const hash = createHash('sha256');
  const visit = (file: string): void => {
    if (!existsSync(file)) return;
    if (statSync(file).isDirectory()) {
      for (const entry of readdirSync(file).toSorted()) visit(path.join(file, entry));
      return;
    }
    hash.update(path.relative(appDir, file)).update(readFileSync(file));
  };
  for (const entry of readdirSync(appDir).toSorted()) {
    if (entry.startsWith('tests') || /^e2e\..*config\.m?ts$/.test(entry)) visit(path.join(appDir, entry));
  }
  visit(path.join(appDir, '.e2e', 'cache'));
  return hash.digest('hex');
}

function runEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: '1', E2E_TELEMETRY_DISABLED: '1', NO_COLOR: '1' };
  delete env.E2E_CACHE_DIR;
  for (const name of Object.keys(env)) if (name.startsWith('GITHUB_')) delete env[name];
  return env;
}

function runErrors(text: string): string {
  try {
    const report = JSON.parse(text) as { run?: { errors?: readonly { code: string; message: string }[] } };
    return (report.run?.errors ?? []).map((error) => `${error.code}: ${error.message}\n`).join('');
  } catch {
    return '';
  }
}

function resultArgs(root: string, appDir: string, outDir: string): { args: string[]; written: string } {
  const cli = readFileSync(path.join(root, 'packages', 'e2e', 'dist', 'cli', 'index.js'), 'utf8');
  if (cli.includes("'--output <dir>'")) {
    const written = path.join(appDir, '.e2e-bench-ab');
    return { args: ['--output', written], written };
  }
  const written = path.join(outDir, 'artifacts');
  return { args: ['--artifacts', written], written };
}

function runOnce(root: string, suite: string, runArgs: readonly string[], outDir: string): Promise<Sample> {
  const appDir = path.join(root, 'apps', suite);
  const results = resultArgs(root, appDir, outDir);
  const bin = path.join(appDir, 'node_modules', 'e2e', 'dist', 'cli', 'bin.js');
  const args = [bin, 'run', '--reporter', 'json', ...results.args, ...runArgs];
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(process.execPath, args, { cwd: appDir, env: runEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8000); });
    child.on('close', (code) => {
      const wallMs = Number(process.hrtime.bigint() - started) / 1e6;
      const text = Buffer.concat(stdout).toString('utf8');
      writeFileSync(path.join(outDir, 'report.json'), text);
      rmSync(results.written, { recursive: true, force: true });
      const errors = runErrors(text);
      if ((code !== 0 && code !== 1) || errors !== '') fail(`e2e run exited ${code} in ${appDir}\n${errors}${stderr}`);
      const sample = sampleFromReport(JSON.parse(text) as ReportDocument, wallMs);
      if (![...sample.cases.values()].some((entry) => entry.durationMs > 0)) fail(`e2e run attempted no test in ${appDir}\n${stderr}`);
      resolve(sample);
    });
  });
}

function machine(): string {
  const cpus = os.cpus();
  const load = os.loadavg()[0]!;
  return `${os.platform()} ${os.arch()}, ${cpus[0]?.model ?? 'unknown CPU'} x${cpus.length}, Node ${process.versions.node}, load ${load.toFixed(1)}`;
}

const suite = options.suite;
const threshold = Number(options.threshold) / 100;
if (!(threshold > 0)) fail('--threshold must be a positive percent');
const floorMs = integer('floor', 0);
const minPairs = integer('min-pairs', 2);
const maxPairs = Math.max(integer('max-pairs', 2), minPairs);
const batch = integer('batch');
const warmup = integer('warmup', 0);
const timeoutMs = integer('timeout') * 60_000;
const seed = integer('seed', 0);
if (!existsSync(path.join(REPO_ROOT, 'apps', suite, 'package.json'))) fail(`no app at apps/${suite}`);

const baseSha = git('merge-base', options.base, 'HEAD');
const headSha = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain').length > 0;
const resultFlag = forwarded.find((arg) => /^--(output|artifacts)(=|$)/.test(arg));
if (resultFlag !== undefined) fail(`${resultFlag.split('=')[0]!} is set by bench:ab; leave it out of the e2e run arguments`);
const runArgs = [
  '--workers', options.workers,
  ...(options.config === undefined ? [] : ['--config', options.config]),
  ...forwarded,
];

const baseRoot = baseCheckout(baseSha, suite);
if (!options['no-build']) {
  log('building head');
  buildCheckout(REPO_ROOT, suite);
}
const suiteDiffers = suiteDigest(path.join(baseRoot, 'apps', suite)) !== suiteDigest(path.join(REPO_ROOT, 'apps', suite));
if (suiteDiffers) log('the suite differs between base and head; each side runs its own');
const cores = os.cpus().length;
if (os.loadavg()[0]! > cores / 2) log(`load average ${os.loadavg()[0]!.toFixed(1)} on ${cores} cores; timings will be noisy`);

const outRoot = path.resolve(options.out ?? path.join(os.tmpdir(), 'e2e-bench-ab', 'runs', new Date().toISOString().replaceAll(':', '-')));
mkdirSync(outRoot, { recursive: true, mode: 0o700 });
const random = seededRandom(seed);
const base: Sample[] = [];
const head: Sample[] = [];
const order: ('base-first' | 'head-first')[] = [];

async function pair(index: number, measured: boolean): Promise<void> {
  const headFirst = random() < 0.5;
  const dir = path.join(outRoot, measured ? `pair-${index}` : `warmup-${index}`);
  const sides = headFirst ? (['head', 'base'] as const) : (['base', 'head'] as const);
  const results: Partial<Record<'base' | 'head', Sample>> = {};
  for (const side of sides) {
    const outDir = path.join(dir, side);
    mkdirSync(outDir, { recursive: true });
    results[side] = await runOnce(side === 'base' ? baseRoot : REPO_ROOT, suite, runArgs, outDir);
  }
  if (!measured) return;
  base.push(results.base!);
  head.push(results.head!);
  order.push(headFirst ? 'head-first' : 'base-first');
  const suiteMs = (sample: Sample) => [...sample.cases.values()].reduce((sum, entry) => sum + entry.durationMs, 0);
  const b = suiteMs(results.base!);
  const h = suiteMs(results.head!);
  log(`pair ${index}: base ${(b / 1000).toFixed(2)} s, head ${(h / 1000).toFixed(2)} s (${headFirst ? 'head' : 'base'} first)`);
}

for (let index = 1; index <= warmup; index += 1) {
  log(`warmup pair ${index}`);
  await pair(index, false);
}
const started = Date.now();
const headlineVerdict = () => compareSamples(base, head, { threshold, floorMs }).timings.find((row) => row.name === SUITE)?.delta.verdict ?? 'unresolved';
let stop: string | undefined;
while (stop === undefined && base.length < maxPairs) {
  await pair(base.length + 1, true);
  const due = base.length >= minPairs && ((base.length - minPairs) % batch === 0 || base.length === maxPairs);
  if (!due) continue;
  if (headlineVerdict() !== 'unresolved') stop = `resolved after ${base.length} pairs`;
  else if (Date.now() - started > timeoutMs) stop = `stopped at the ${options.timeout}-minute timeout, unresolved`;
}
stop ??= `stopped at the ${maxPairs}-pair budget, unresolved`;

const comparison = compareSamples(base, head, { threshold, floorMs });
const header = {
  base: { ref: `merge base with ${options.base}`, sha: baseSha },
  head: { sha: headSha, dirty },
  suite: `apps/${suite}`,
  command: ['e2e run', ...runArgs].join(' '),
  threshold,
  floorMs,
  stop,
  machine: machine(),
  suiteDiffers,
};
const markdown = renderMarkdown(header, comparison);
const serialize = (sample: Sample) => ({
  exitCode: sample.exitCode,
  wallMs: sample.wallMs,
  counters: sample.counters,
  cases: Object.fromEntries([...sample.cases].map(([key, entry]) => [key, { durationMs: entry.durationMs, timings: entry.timings }])),
});
writeFileSync(path.join(outRoot, 'summary.md'), markdown);
writeFileSync(path.join(outRoot, 'result.json'), `${JSON.stringify({
  version: 'bench-ab/1',
  header,
  comparison,
  pairs: base.map((sample, index) => ({ pair: index + 1, order: order[index], base: serialize(sample), head: serialize(head[index]!) })),
}, null, 2)}\n`);
process.stdout.write(markdown);
log(`wrote ${path.join(outRoot, 'summary.md')} and result.json`);
