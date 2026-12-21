import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestFilterCandidate, TestFilterContext } from 'e2e';
import { onTestFinished } from 'vitest';
import type { DecisionFilterOptions } from '../src/index.ts';

type DecisionModel = DecisionFilterOptions['model'];
type Decider = Extract<DecisionModel, { doDecide: unknown }>;
type DecideCall = Parameters<Decider['doDecide']>[0];
type DecideResult = Awaited<ReturnType<Decider['doDecide']>>;

export interface DecideRequest {
  readonly state: unknown;
  readonly instructions: Readonly<Record<string, string>>;
  readonly abortSignal: AbortSignal | undefined;
  readonly providerOptions: DecideCall['providerOptions'];
}

export function scriptedJudge(
  resolve: (instructions: string) => number,
  before?: (call: number, request: DecideRequest) => void | Promise<void>,
  { inputTokens = 10, providerMetadata }: { readonly inputTokens?: number; readonly providerMetadata?: DecideResult['providerMetadata'] | ((call: number) => DecideResult['providerMetadata']) } = {},
): { model: DecisionModel; requests: DecideRequest[] } {
  const requests: DecideRequest[] = [];
  const model: Decider = {
    specificationVersion: 'v4',
    provider: 'scripted',
    modelId: 'scripted-judge',
    supportedQuestionTypes: ['boolean'],
    async doDecide(call: DecideCall): Promise<DecideResult> {
      const json = call.state.find((part) => part.type === 'json');
      const instructions = Object.fromEntries(Object.entries(call.questions).map(([id, question]) => [id, String(question.instructions)]));
      const request = { state: json?.type === 'json' ? json.value : undefined, instructions, abortSignal: call.abortSignal, providerOptions: call.providerOptions };
      requests.push(request);
      const index = requests.length - 1;
      await before?.(index, request);
      const metadata = typeof providerMetadata === 'function' ? providerMetadata(index) : providerMetadata;
      const answers = Object.fromEntries(Object.entries(instructions).map(([id, text]) => [id, { type: 'boolean' as const, probability: resolve(text) }]));
      return { answers, warnings: [], usage: { inputTokens, outputTokens: 0 }, response: { modelId: 'scripted-judge' }, ...(metadata === undefined ? {} : { providerMetadata: metadata }) };
    },
  };
  return { model, requests };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'e2e',
      GIT_AUTHOR_EMAIL: 'e2e@example.test',
      GIT_COMMITTER_NAME: 'e2e',
      GIT_COMMITTER_EMAIL: 'e2e@example.test',
    },
  }).trim();
}

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
}

export interface ChangedRepo {
  readonly root: string;
  readonly projectRoot: string;
  readonly base: string;
  readonly files: readonly string[];
}

export function changedRepo(
  base: Readonly<Record<string, string>>,
  change: Readonly<Record<string, string>>,
  { project = '.', config = {} }: { readonly project?: string; readonly config?: Readonly<Record<string, string>> } = {},
): ChangedRepo {
  const root = mkdtempSync(path.join(os.tmpdir(), 'e2e-decision-filter-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '--quiet');
  for (const [key, value] of Object.entries(config)) git(root, 'config', key, value);
  writeFiles(root, base);
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '-m', 'base');
  const baseCommit = git(root, 'rev-parse', 'HEAD');
  writeFiles(root, change);
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--allow-empty', '-m', 'change');
  return { root, projectRoot: path.join(root, project), base: baseCommit, files: Object.keys(change).toSorted() };
}

export function commitAll(repo: ChangedRepo): void {
  git(repo.root, 'add', '--all');
  git(repo.root, 'commit', '--quiet', '-m', 'change');
}

export const SECRET = 'sk-test-4f9c2b7e1d';

export function filterContext(repo: ChangedRepo, configFile?: string): { context: TestFilterContext; logs: string[] } {
  const logs: string[] = [];
  const context: TestFilterContext = {
    projectRoot: repo.projectRoot,
    changes: { base: repo.base, root: repo.root, files: repo.files },
    configFile,
    signal: new AbortController().signal,
    log: (line) => {
      logs.push(line);
    },
    redact: (text) => text.replaceAll(SECRET, '[redacted]'),
  };
  return { context, logs };
}

export function candidate(file: string, ...titlePath: string[]): TestFilterCandidate {
  return { id: `${file}::${titlePath.join('::')}`, file, titlePath, tags: [] };
}

export function withSetup(test: TestFilterCandidate, setupFile: string): TestFilterCandidate {
  return { ...test, setupFile };
}
