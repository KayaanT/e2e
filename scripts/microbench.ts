import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { renderSummary, repeatabilityFailures, type Mode, type Result, type BenchRow, type SideResult } from './microbench/markdown.ts';
import { assess, cachegrindTotal, slope, spreadOf, type Measurement, type Tool } from './microbench/stats.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CHILD = path.join(import.meta.dirname, 'microbench', 'child.mjs');
const run = promisify(execFile);

const COMMON_FLAGS = [
  '--predictable',
  '--single-threaded',
  '--predictable-gc-schedule',
  '--random-seed=42',
  '--hash-seed=42',
  '--expose-gc',
  '--v8-pool-size=0',
  '--no-memory-protection-keys',
];
const FLAGS: Record<Mode, readonly string[]> = { jit: COMMON_FLAGS, jitless: ['--jitless', ...COMMON_FLAGS] };

const { values: options } = parseArgs({
  options: {
    root: { type: 'string', default: REPO_ROOT },
    'base-root': { type: 'string' },
    mode: { type: 'string', default: 'jitless' },
    tool: { type: 'string' },
    trials: { type: 'string', default: '3' },
    multiplier: { type: 'string', default: '3' },
    'expect-same': { type: 'boolean', default: false },
    threshold: { type: 'string' },
    case: { type: 'string', default: '' },
    jobs: { type: 'string', default: String(os.availableParallelism()) },
    out: { type: 'string' },
    'keep-raw': { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  process.stderr.write(`microbench: ${message}\n`);
  process.exit(2);
}

function log(message: string): void {
  process.stderr.write(`microbench: ${message}\n`);
}

function integer(name: 'trials' | 'multiplier' | 'jobs', min: number): number {
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < min) fail(`--${name} must be an integer of at least ${min}`);
  return value;
}

function hasValgrind(): boolean {
  return spawnSync('valgrind', ['--version'], { stdio: 'ignore' }).status === 0;
}

const NO_ASLR: readonly string[] =
  process.platform === 'linux' && spawnSync('setarch', [os.machine(), '-R', 'true'], { stdio: 'ignore' }).status === 0
    ? ['setarch', os.machine(), '-R']
    : [];

function shaOf(root: string): string {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

function machine(tool: Tool): string {
  const cpu = os.cpus()[0]?.model.trim() ?? 'unknown CPU';
  const valgrind = tool === 'cachegrind' ? `, ${execFileSync('valgrind', ['--version'], { encoding: 'utf8' }).trim()}` : '';
  const aslr = NO_ASLR.length > 0 ? ', ASLR off' : '';
  return `${os.platform()} ${os.arch()}, ${cpu}, Node ${process.version}${valgrind}${aslr}`;
}

interface CaseInfo {
  readonly name: string;
  readonly iterations: number;
}

function listCases(filter: string): CaseInfo[] {
  const all = JSON.parse(execFileSync(process.execPath, [CHILD, '--list'], { encoding: 'utf8' })) as CaseInfo[];
  const selected = all.filter((entry) => entry.name.includes(filter));
  if (selected.length === 0) fail(`--case ${JSON.stringify(filter)} matches none of: ${all.map((entry) => entry.name).join(', ')}`);
  return selected;
}

const CHILD_ENV: NodeJS.ProcessEnv = {
  PATH: process.env['PATH'] ?? '/usr/bin:/bin',
  HOME: os.homedir(),
  LANG: 'C',
  TZ: 'UTC',
  UV_THREADPOOL_SIZE: '1',
};

async function measureOnce(tool: Tool, root: string, name: string, mode: Mode, iterations: number, rawFile: string): Promise<Measurement> {
  const node = [process.execPath, ...FLAGS[mode], CHILD, root, name, String(iterations)];
  const [command, ...args] = [
    ...NO_ASLR,
    ...(tool === 'cachegrind'
      ? ['valgrind', '-q', '--tool=cachegrind', '--cache-sim=no', '--smc-check=all-non-file', `--cachegrind-out-file=${rawFile}`]
      : []),
    ...node,
  ];
  let stdout: string;
  try {
    ({ stdout } = await run(command as string, args, { env: CHILD_ENV, maxBuffer: 16 * 1024 * 1024 }));
  } catch (error) {
    const output = error as { stderr?: string; message: string };
    throw new Error(`${name} (${mode}, ${iterations} iterations, ${root}) failed: ${(output.stderr ?? output.message).slice(-4000)}`, { cause: error });
  }
  const { ns } = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { ns?: number };
  if (typeof ns !== 'number') throw new Error(`${name} (${mode}) printed no result: ${stdout.slice(-1000)}`);
  if (tool === 'time') return { iterations, total: ns };
  const total = cachegrindTotal(readFileSync(rawFile, 'utf8'));
  if (!options['keep-raw']) rmSync(rawFile);
  return { iterations, total };
}

async function pool(tasks: readonly (() => Promise<void>)[], jobs: number): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const task = tasks[next] as () => Promise<void>;
      next += 1;
      await task();
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, worker));
}

async function main(): Promise<void> {
  const tool = (options.tool ?? (hasValgrind() ? 'cachegrind' : undefined)) as Tool | undefined;
  if (tool === undefined) fail('valgrind is not on PATH; install it (Linux only), or pass --tool time for noisy wall time');
  if (tool !== 'cachegrind' && tool !== 'time') fail('--tool must be cachegrind or time');
  if (tool === 'cachegrind' && !hasValgrind()) fail('--tool cachegrind needs valgrind on PATH');
  if (options.mode !== 'both' && options.mode !== 'jit' && options.mode !== 'jitless') fail('--mode must be jitless, jit, or both');
  const modes: Mode[] = options.mode === 'both' ? ['jit', 'jitless'] : [options.mode];
  const trials = integer('trials', 1);
  const multiplier = integer('multiplier', 2);
  const jobs = tool === 'time' ? 1 : integer('jobs', 1);
  const thresholdPercent = Number(options.threshold ?? (tool === 'cachegrind' ? '0.5' : '2'));
  if (!(thresholdPercent >= 0)) fail('--threshold must be a non-negative number');

  const headRoot = realpathSync(options.root);
  const baseRoot = options['base-root'] === undefined ? undefined : realpathSync(options['base-root']);
  const sides = baseRoot === undefined ? (['head'] as const) : (['base', 'head'] as const);
  const roots = { base: baseRoot ?? headRoot, head: headRoot };
  if (options['expect-same'] && baseRoot === undefined) fail('--expect-same needs --base-root');
  const expectSame = options['expect-same'] || baseRoot === headRoot;
  if (roots.base.length !== roots.head.length) {
    log(`warning: the roots' paths differ in length (${roots.base.length} and ${roots.head.length}); a fixed offset between them can show up as a change`);
  }
  const cases = listCases(options.case);
  const out = path.resolve(options.out ?? path.join(os.tmpdir(), 'e2e-microbench', new Date().toISOString().replaceAll(':', '-')));
  mkdirSync(out, { recursive: true });
  if (process.platform === 'linux' && NO_ASLR.length === 0) {
    log('warning: setarch -R cannot run here, so address space randomization stays on and counts may vary more between processes');
  }
  log(`${tool}, ${modes.join(' and ')}, ${cases.length} case(s), ${trials} trial(s), ${jobs} job(s); writing ${out}`);

  const perIteration = new Map<string, number[]>();
  const key = (mode: Mode, name: string, side: string): string => `${mode}\0${name}\0${side}`;
  const tasks: (() => Promise<void>)[] = [];
  for (const mode of modes) {
    for (let trial = 0; trial < trials; trial += 1) {
      for (const [index, benchCase] of cases.entries()) {
        const order = (trial + index) % 2 === 0 ? sides : sides.toReversed();
        for (const side of order) {
          tasks.push(async () => {
            const dir = path.join(out, 'raw', mode, side, benchCase.name.replaceAll('/', '_'));
            mkdirSync(dir, { recursive: true });
            const low = await measureOnce(tool, roots[side], benchCase.name, mode, benchCase.iterations, path.join(dir, `${trial}-low.out`));
            const high = await measureOnce(tool, roots[side], benchCase.name, mode, benchCase.iterations * multiplier, path.join(dir, `${trial}-high.out`));
            const values = perIteration.get(key(mode, benchCase.name, side)) ?? [];
            values[trial] = slope(low, high);
            perIteration.set(key(mode, benchCase.name, side), values);
            log(`${mode} ${benchCase.name} ${side} trial ${trial + 1}/${trials}: ${values[trial]?.toFixed(1)}`);
          });
        }
      }
    }
  }
  await pool(tasks, jobs);

  const shas = { base: shaOf(roots.base), head: shaOf(roots.head) };
  const sideResult = (mode: Mode, name: string, side: 'base' | 'head'): SideResult => {
    const values = perIteration.get(key(mode, name, side)) ?? [];
    return { sha: shas[side], perIteration: values, spread: spreadOf(values) };
  };
  const rows: BenchRow[] = modes.flatMap((mode) =>
    cases.map((benchCase): BenchRow => {
      const head = sideResult(mode, benchCase.name, 'head');
      if (baseRoot === undefined) return { case: benchCase.name, mode, head };
      const base = sideResult(mode, benchCase.name, 'base');
      return { case: benchCase.name, mode, head, base, assessment: assess(tool, base.perIteration, head.perIteration, thresholdPercent) };
    }),
  );
  const result: Result = {
    tool,
    trials,
    multiplier,
    thresholdPercent,
    expectSame,
    flags: FLAGS,
    machine: machine(tool),
    rows,
  };
  const summary = renderSummary(result);
  writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(path.join(out, 'summary.md'), summary);
  if (process.env['GITHUB_STEP_SUMMARY'] !== undefined) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], summary);
  process.stdout.write(summary);
  const failures = repeatabilityFailures(result);
  if (failures.length > 0) {
    log(`repeatability check failed: ${failures.map((row) => `${row.case} (${row.mode})`).join(', ')}`);
    process.exitCode = 1;
  }
}

await main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
