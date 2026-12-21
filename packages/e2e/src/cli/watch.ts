import { existsSync, readdirSync, statSync, watch as fsWatch } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import * as clack from '@clack/prompts';
import { builtinId } from '../report/builtin-id.ts';
import picocolors from 'picocolors';
import { discoverConfig } from '../config/load.ts';
import { compileGlob, compileGlobList, GLOB_SYNTAX, literalPrefix, matchesGlob, type CompiledGlobList } from '@e2e-dev/core/lib/internal/globs';
import type { RunOptions, RunOutcome } from '../run/runner.ts';
import { Keyboard, type Keypress } from './keyboard.ts';
import type { SignalLadder } from './signals.ts';
import { compileTitlePattern, titlePatternText } from './title-pattern.ts';

export type WatchTrigger =
  | { readonly kind: 'start' }
  | { readonly kind: 'files'; readonly files: readonly string[] }
  | { readonly kind: 'source'; readonly files: readonly string[] }
  | { readonly kind: 'config' }
  | { readonly kind: 'key'; readonly key: 'a' | 'r' | 'f' | 'u' };

export interface WatchFilters {
  readonly file: string | undefined;
  readonly title: RegExp | undefined;
}

export const NO_FILTERS: WatchFilters = { file: undefined, title: undefined };

export function planRun(base: RunOptions, filters: WatchFilters, trigger: WatchTrigger): RunOptions {
  if (trigger.kind === 'start') return { ...base, freshGraph: true };
  const filtered: RunOptions = {
    ...base,
    freshGraph: true,
    lastFailed: false,
    changedSince: undefined,
    sinceLastRun: undefined,
    passWithNoTests: true,
    files: filters.file === undefined ? base.files : [filters.file],
    grep: filters.title === undefined ? base.grep : [filters.title],
  };
  switch (trigger.kind) {
    case 'files':
      return { ...filtered, files: trigger.files };
    case 'source':
    case 'config':
      return filtered;
    case 'key':
      switch (trigger.key) {
        case 'a':
          return { ...filtered, files: base.files, grep: base.grep };
        case 'r':
          return filtered;
        case 'f':
          return { ...filtered, files: [], lastFailed: true };
        case 'u':
          return { ...filtered, updateSnapshots: true };
      }
  }
}

export interface WatchScope {
  readonly projectRoot: string;
  readonly configPath: string | undefined;
  readonly tests: readonly string[];
  readonly written: readonly string[];
  readonly writtenFiles: readonly string[];
}

function scopeOf(config: RunOutcome['config'], cwd: string, base: RunOptions): WatchScope {
  const { configPath, timings } = base;
  const timingsFile = (projectRoot: string): string[] => (timings === undefined ? [] : [path.resolve(projectRoot, timings)]);
  if (config !== undefined) {
    const { projectRoot, configPath: loadedPath, tests, output, cache } = config;
    return { projectRoot, configPath: loadedPath, tests, written: [path.resolve(projectRoot, output), cache.dir], writtenFiles: timingsFile(projectRoot) };
  }
  try {
    const discovered = discoverConfig(cwd, configPath);
    return { projectRoot: discovered.projectRoot, configPath: discovered.configPath, tests: [], written: [], writtenFiles: timingsFile(discovered.projectRoot) };
  } catch {
    return { projectRoot: cwd, configPath: undefined, tests: [], written: [], writtenFiles: [] };
  }
}

export type WatchChange =
  | { readonly kind: 'test'; readonly file: string }
  | { readonly kind: 'source'; readonly file: string }
  | { readonly kind: 'config' };

const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.json']);

function skippedDirectory(name: string): boolean {
  return name === 'node_modules' || name.startsWith('.');
}

function isInside(dir: string, absolutePath: string): boolean {
  const relative = path.relative(dir, absolutePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function classifyChange(scope: WatchScope, globs: CompiledGlobList, absolutePath: string): WatchChange | undefined {
  if (scope.configPath !== undefined && path.resolve(absolutePath) === scope.configPath) return { kind: 'config' };
  if (scope.written.some((dir) => isInside(dir, absolutePath))) return undefined;
  if (scope.writtenFiles.includes(path.resolve(absolutePath))) return undefined;
  const relative = path.relative(scope.projectRoot, absolutePath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  const segments = relative.split(path.sep);
  if (segments.slice(0, -1).some(skippedDirectory)) return undefined;
  const file = segments.join('/');
  if (globs.include.some((glob) => matchesGlob(glob, file))) {
    return globs.exclude.some((glob) => matchesGlob(glob, file)) ? undefined : { kind: 'test', file };
  }
  return SOURCE_EXTENSIONS.has(path.extname(file)) ? { kind: 'source', file } : undefined;
}

export interface WatchRoot {
  readonly dir: string;
  readonly recursive: boolean;
}

export function watchRoots(scope: WatchScope, globs: CompiledGlobList): WatchRoot[] {
  const roots: WatchRoot[] = [];
  for (const glob of globs.include) {
    let dir = path.join(scope.projectRoot, ...literalPrefix(glob));
    if (literalPrefix(glob).length === glob.segments.length) dir = path.dirname(dir);
    while (!existsSync(dir) && dir !== scope.projectRoot && dir.startsWith(scope.projectRoot)) dir = path.dirname(dir);
    if (dir === scope.projectRoot) {
      roots.push({ dir, recursive: false }, ...childDirectories(dir, scope.written).map((child) => ({ dir: child, recursive: true })));
    } else {
      roots.push({ dir, recursive: true });
    }
  }
  if (scope.configPath !== undefined) roots.push({ dir: path.dirname(scope.configPath), recursive: false });
  return roots.filter(
    (root, index) =>
      roots.findIndex((other) => other.dir === root.dir && other.recursive === root.recursive) === index &&
      !roots.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.recursive &&
          (other.dir === root.dir ? otherIndex < index || !root.recursive : root.dir.startsWith(`${other.dir}${path.sep}`)),
      ),
  );
}

function childDirectories(dir: string, written: readonly string[]): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !skippedDirectory(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .filter((child) => !written.some((out) => isInside(out, child)))
      .toSorted();
  } catch {
    return [];
  }
}

export interface RootWatcher {
  close(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type WatchFn = (
  dir: string,
  options: { readonly recursive: boolean },
  listener: (event: string, filename: string | Buffer | null) => void,
) => RootWatcher;

export interface WatchChanges {
  readonly files: readonly string[];
  readonly sources: readonly string[];
  readonly config: boolean;
}

export const DEBOUNCE_MS = 100;

export class ChangeWatcher {
  private readonly watchers: RootWatcher[] = [];
  private readonly files = new Set<string>();
  private readonly sources = new Set<string>();
  private config = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly globs: CompiledGlobList;

  constructor(
    private readonly scope: WatchScope,
    private readonly onChanges: (changes: WatchChanges) => void,
    private readonly onLost: (dir: string, error: Error) => void,
    private readonly watch: WatchFn = fsWatch,
  ) {
    this.globs = compileGlobList(scope.tests);
  }

  start(): WatchRoot[] {
    const watched: WatchRoot[] = [];
    for (const root of watchRoots(this.scope, this.globs)) {
      let watcher: RootWatcher;
      try {
        watcher = this.watch(root.dir, { recursive: root.recursive }, (event, filename) => this.onEvent(root, event, filename));
      } catch (cause) {
        this.onLost(root.dir, cause instanceof Error ? cause : new Error(String(cause)));
        continue;
      }
      watcher.on('error', (error) => {
        watcher.close();
        const index = this.watchers.indexOf(watcher);
        if (index !== -1) this.watchers.splice(index, 1);
        this.onLost(root.dir, error);
      });
      this.watchers.push(watcher);
      watched.push(root);
    }
    return watched;
  }

  close(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.stopWatching();
  }

  private stopWatching(): void {
    for (const watcher of this.watchers.splice(0)) watcher.close();
  }

  private onEvent(root: WatchRoot, event: string, filename: string | Buffer | null): void {
    if (filename === null) return;
    const absolutePath = path.join(root.dir, filename.toString());
    if (!root.recursive && event === 'rename' && isDirectory(absolutePath) && !skippedDirectory(path.basename(absolutePath))) {
      this.stopWatching();
      this.start();
      return;
    }
    const change = classifyChange(this.scope, this.globs, absolutePath);
    if (change !== undefined) this.record(change);
  }

  private record(change: WatchChange): void {
    if (change.kind === 'config') this.config = true;
    else if (change.kind === 'test') this.files.add(change.file);
    else this.sources.add(change.file);
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const changes: WatchChanges = { files: [...this.files].toSorted(), sources: [...this.sources].toSorted(), config: this.config };
      this.files.clear();
      this.sources.clear();
      this.config = false;
      this.onChanges(changes);
    }, DEBOUNCE_MS);
  }
}

function isDirectory(absolutePath: string): boolean {
  try {
    return statSync(absolutePath).isDirectory();
  } catch {
    return false;
  }
}

export function triggerOf(scope: WatchScope, changes: WatchChanges): WatchTrigger | undefined {
  if (changes.config) return { kind: 'config' };
  const existing = (files: readonly string[]): string[] => files.filter((file) => existsSync(path.join(scope.projectRoot, file)));
  const sources = existing(changes.sources);
  if (sources.length > 0) return { kind: 'source', files: sources };
  const files = existing(changes.files);
  return files.length === 0 ? undefined : { kind: 'files', files };
}

const TRIGGER_RANK: Record<WatchTrigger['kind'], number> = { start: 0, files: 1, source: 2, key: 3, config: 4 };

export function mergeTriggers(first: WatchTrigger, second: WatchTrigger): WatchTrigger {
  if ((first.kind === 'files' && second.kind === 'files') || (first.kind === 'source' && second.kind === 'source')) {
    return { kind: first.kind, files: [...new Set([...first.files, ...second.files])].toSorted() };
  }
  return TRIGGER_RANK[second.kind] > TRIGGER_RANK[first.kind] ? second : first;
}

export type WatchKey = 'a' | 'r' | 'f' | 'u' | 'p' | 't' | 'h' | 'q' | 'cancel' | 'interrupt' | 'suspend';

export function keyOf(press: Keypress): WatchKey | undefined {
  if (press.ctrl) {
    if (press.name === 'c' || press.name === 'd') return 'interrupt';
    return press.name === 'z' ? 'suspend' : undefined;
  }
  switch (press.name) {
    case 'return':
      return 'a';
    case 'escape':
      return 'interrupt';
    case 'space':
    case 'c':
      return 'cancel';
    case 'a':
    case 'r':
    case 'f':
    case 'u':
    case 'p':
    case 't':
    case 'h':
    case 'q':
      return press.name;
    default:
      return undefined;
  }
}

const HELP_LINES: readonly (readonly [key: string, meaning: string])[] = [
  ['a, enter', 'rerun all tests'],
  ['r', 'rerun current pattern tests'],
  ['f', 'rerun only failed tests'],
  ['u', 'update snapshot'],
  ['p', 'filter by a filename'],
  ['t', 'filter by a test name regex pattern'],
  ['q', 'quit'],
];

function helpText(pc: ReturnType<typeof picocolors.createColors>, full: boolean): string {
  const press = (key: string, meaning: string): string => `${pc.dim('press')} ${pc.bold(key)} ${pc.dim(`to ${meaning}`)}`;
  if (!full) return `${press('h', 'show help')}${pc.dim(',')} ${press('q', 'quit')}\n`;
  return HELP_LINES.map(([key, meaning]) => `  ${press(key, meaning)}`).join('\n') + '\n';
}

function triggerLabel(trigger: WatchTrigger): string {
  switch (trigger.kind) {
    case 'files':
    case 'source':
      return trigger.files.join(', ');
    case 'config':
      return 'config changed';
    case 'key':
      return { a: 'all tests', r: 'current pattern', f: 'failed tests', u: 'update snapshot' }[trigger.key];
    case 'start':
      return 'start';
  }
}

export function bannerText(pc: ReturnType<typeof picocolors.createColors>, trigger: WatchTrigger, filters: WatchFilters, count: number): string {
  const why = triggerLabel(trigger);
  const applied = [
    ...(filters.file === undefined ? [] : [`files: ${filters.file}`]),
    ...(filters.title === undefined ? [] : [`title: ${titlePatternText(filters.title)}`]),
  ];
  const filter = applied.length === 0 ? '' : pc.dim(` (${applied.join(', ')})`);
  return `${pc.inverse(pc.bold(' RERUN '))} ${why}${filter} ${pc.dim(`x${count}`)}\n\n`;
}

const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H';

export interface RunCancel {
  readonly interruptSignal: AbortSignal;
  readonly forceSignal: AbortSignal;
  readonly stop: () => void;
}

export interface WatchSessionOptions {
  readonly base: RunOptions;
  readonly cwd: string;
  readonly signals: SignalLadder;
  readonly run: (options: RunOptions, cancel: RunCancel, keys: Pick<Keyboard<WatchKey>, 'pause' | 'resume'> | undefined) => Promise<RunOutcome>;
  readonly stdin: NodeJS.ReadStream | undefined;
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly pc: ReturnType<typeof picocolors.createColors>;
  readonly clear: boolean;
  readonly watch?: WatchFn | undefined;
}

export async function watchSession(options: WatchSessionOptions): Promise<number> {
  const { pc, signals } = options;
  let filters = NO_FILTERS;
  let trigger: WatchTrigger = { kind: 'start' };
  let pending: WatchTrigger | undefined;
  let count = 0;
  let scope: WatchScope | undefined;
  let watcher: ChangeWatcher | undefined;
  let running: RunCancel | undefined;
  let wake: ((value: Wake) => void) | undefined;
  let closePrompt: (() => void) | undefined;
  let exitCode = 0;

  const arrive = (next: WatchTrigger): void => {
    if (wake === undefined) pending = pending === undefined ? next : mergeTriggers(pending, next);
    else wake(next);
  };
  const keyboard = options.stdin === undefined ? undefined : new Keyboard(options.stdin, keyOf);
  keyboard?.listen((key, press) => {
    if (key === 'interrupt') {
      if (press.ctrl && press.name === 'c') closePrompt = undefined;
      signals.escalate();
      return;
    }
    if (key === 'suspend') {
      keyboard.suspend();
      return;
    }
    if (running !== undefined) {
      running.stop();
      return;
    }
    switch (key) {
      case 'cancel':
        return;
      case 'q':
        wake?.('quit');
        return;
      case 'h':
        options.write(helpText(pc, true));
        return;
      case 'p':
      case 't':
        wake?.(key);
        return;
      case 'a':
        filters = NO_FILTERS;
        arrive({ kind: 'key', key });
        return;
      case 'r':
      case 'f':
      case 'u':
        arrive({ kind: 'key', key });
    }
  });
  const quit = (): void => {
    wake?.('quit');
    closePrompt?.();
  };
  signals.interruptSignal.addEventListener('abort', quit, { once: true });
  const waiting = (): void =>
    options.write(`\n${pc.dim('Waiting for file changes...')}\n${keyboard === undefined ? '' : `  ${helpText(pc, false)}`}`);
  const terminal = terminalStream(options.write);
  let watched: WatchRoot[] = [];
  const rescope = (next: WatchScope): boolean => {
    if (scope !== undefined && sameScope(scope, next)) return false;
    watcher?.close();
    scope = next;
    watcher = new ChangeWatcher(
      next,
      (changes) => {
        const change = triggerOf(next, changes);
        if (change !== undefined) arrive(change);
      },
      (dir, error) => options.write(`${pc.yellow('stopped watching')} ${dir}: ${error.message}; the keys still rerun\n`),
      options.watch,
    );
    watched = watcher.start();
    return true;
  };

  try {
    rescope(scopeOf(undefined, options.cwd, options.base));
    for (;;) {
      const interrupt = new AbortController();
      const force = new AbortController();
      const cancel: RunCancel = {
        interruptSignal: interrupt.signal,
        forceSignal: force.signal,
        stop: () => {
          if (interrupt.signal.aborted) {
            force.abort();
          } else {
            interrupt.abort();
          }
        },
      };
      running = cancel;
      count += 1;
      if (trigger.kind !== 'start') {
        options.write(`${options.clear ? CLEAR_SCREEN : '\n'}${bannerText(pc, trigger, filters, count)}`);
      }
      const outcome = await options.run(planRun(options.base, filters, trigger), cancel, keyboard);
      running = undefined;
      if (signals.interruptSignal.aborted) {
        exitCode = outcome.exitCode;
        break;
      }
      if (interrupt.signal.aborted) options.write(`\n${pc.yellow('run cancelled')}\n`);
      else exitCode = outcome.exitCode;
      if (outcome.config?.reporters.some((reporter) => builtinId(reporter) === 'json') === true) {
        options.writeError(`${pc.red('error')}: --watch cannot run with the json reporter the config sets: it writes one document to stdout\n`);
        return 2;
      }

      const changed = rescope(scopeOf(outcome.config, options.cwd, options.base));
      if ((changed || count === 1) && watched.length === 0) {
        if (keyboard === undefined) {
          options.write(`${pc.yellow('nothing to watch')}: no test directory or config file to watch, and no terminal for the keys\n`);
          return exitCode;
        }
        options.write(`${pc.yellow('nothing to watch')}: no test directory or config file to watch; the keys still rerun\n`);
      }

      let woken: WatchTrigger | 'quit' | undefined;
      while (woken === undefined) {
        if (signals.interruptSignal.aborted) {
          woken = 'quit';
          break;
        }
        if (pending !== undefined) {
          woken = pending;
          pending = undefined;
          break;
        }
        waiting();
        const value = await new Promise<Wake>((resolve) => {
          wake = (woke) => {
            wake = undefined;
            resolve(woke);
          };
        });
        if (value !== 'p' && value !== 't') {
          woken = value;
          break;
        }
        if (signals.interruptSignal.aborted) continue;
        keyboard?.pause();
        const closer = new AbortController();
        closePrompt = () => closer.abort();
        const prompt = value === 'p' ? promptFile : promptTitle;
        const answer = await prompt(filters, terminal, closer.signal).finally(() => {
          closePrompt = undefined;
        });
        keyboard?.resume();
        if (answer !== undefined && !signals.interruptSignal.aborted) {
          filters = answer;
          woken = { kind: 'key', key: 'r' };
        }
      }
      if (woken === 'quit') break;
      trigger = woken;
    }
  } finally {
    signals.interruptSignal.removeEventListener('abort', quit);
    watcher?.close();
    keyboard?.close();
  }
  return exitCode;
}

type Wake = WatchTrigger | 'quit' | 'p' | 't';

function sameScope(a: WatchScope, b: WatchScope): boolean {
  const same = (x: readonly string[], y: readonly string[]): boolean => x.length === y.length && x.every((item, i) => item === y[i]);
  return a.projectRoot === b.projectRoot && a.configPath === b.configPath && same(a.tests, b.tests) && same(a.written, b.written) && same(a.writtenFiles, b.writtenFiles);
}

async function promptFile(filters: WatchFilters, output: Writable, signal: AbortSignal): Promise<WatchFilters | undefined> {
  const answer = await clack.text({
    output,
    signal,
    message: 'Filter by a file name, path, or glob (empty clears the filter)',
    placeholder: 'signup',
    defaultValue: '',
    initialValue: filters.file ?? '',
    validate: (value) => invalidGlob(value ?? ''),
  });
  if (clack.isCancel(answer)) return undefined;
  const value = answer.trim();
  return { ...filters, file: value === '' ? undefined : value };
}

async function promptTitle(filters: WatchFilters, output: Writable, signal: AbortSignal): Promise<WatchFilters | undefined> {
  const answer = await clack.text({
    output,
    signal,
    message: 'Filter by a test name regex pattern (empty clears the filter)',
    placeholder: 'checkout',
    defaultValue: '',
    initialValue: filters.title === undefined ? '' : titlePatternText(filters.title),
    validate: (value) => invalidPattern((value ?? '').trim()),
  });
  if (clack.isCancel(answer)) return undefined;
  const value = answer.trim();
  return { ...filters, title: value === '' ? undefined : compileTitlePattern(value) };
}

function terminalStream(write: (text: string) => void): Writable {
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      write(chunk.toString());
      callback();
    },
  });
  Object.defineProperty(stream, 'columns', { get: () => process.stdout.columns });
  return stream;
}

function invalidGlob(value: string): string | undefined {
  if (!GLOB_SYNTAX.test(value)) return undefined;
  try {
    compileGlob(value);
    return undefined;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

function invalidPattern(value: string): string | undefined {
  if (value === '') return undefined;
  try {
    compileTitlePattern(value);
    return undefined;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}
