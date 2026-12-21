import path from 'node:path';
import { collapseText } from '@e2e-dev/core/lib/internal/text';
import { builtinFile } from './builtin-id.ts';
import type { Report1Document, ReportChanges, ReportError, ReportExplore, ReportExploreFinding, ReportFilter, ReportResult, ReportStep, ReportTarget } from './build.ts';
import { ENDED_TEXT, orderFindings, SEVERITY_WORDS, stepCountParts } from './explore-text.ts';
import { filterDecision, formatCost, formatTokens, repeatSuffix, shortCommit, statusBucket, tally, type Counters } from './format.ts';
import { leftOutTests } from './left-out.ts';
import { repeatGroups, repeatLine, repeatSummary, type RepeatGroup } from './repeats.ts';
import {
  appErrorLines,
  attemptsLine,
  detailLines,
  evidenceOf,
  failedStepOf,
  type FailedStep,
  failureSource,
  hasAuthoredLabel,
  lastTurnLines,
  MAX_DETAIL_CHARS,
  screenLines,
  sourceText,
  stepLabel,
  toldAttempt,
} from './failure-text.ts';
import { cell, code, formatDuration, link, type MarkdownPlace, MAX_CELL_CHARS, MAX_ID_CHARS, MAX_PATH_CHARS, MAX_TITLE_CHARS, plural } from './markdown-text.ts';
import { outcome, type Outcome } from './outcome.ts';
import { systemLoadWarnings } from './load-warnings.ts';
import { isExploreVerdict } from './traces.ts';
import { posixRelative } from './write.ts';
import type { Reporter } from '../run-types.ts';

type ReportRun = Report1Document['run'];
type ReportArtifact = ReportResult['attempts'][number]['artifacts'][number];
type ArtifactKind = ReportArtifact['kind'];
type Bucket = ReturnType<typeof statusBucket>;

export interface MarkdownReportOptions {
  /** Where the run's artifacts can be fetched: the workflow run page, or a hosted run page. Evidence links there. */
  readonly artifactsUrl?: string | undefined;
  /**
   * The directory the report's artifact paths are relative to, as the reader
   * should see it (`.e2e/results` for a file the project root is read
   * from). Without `artifactsUrl`, evidence is listed as paths under it.
   */
  readonly artifactsDir?: string | undefined;
  /** A link to a source line, when the commit is known. */
  readonly sourceUrl?: ((file: string, line: number) => string) | undefined;
  /**
   * Where each traced result's page is, by result id, as the reader should
   * see the path; the block links there. The runner writes each as
   * `trace.md` in its test's directory under `results/`.
   */
  readonly traces?: ReadonlyMap<string, string> | undefined;
  /**
   * Tells this run's page apart from another's on the same pull request in
   * the headline: `e2e regression: 77 passed`. The GitHub reporter passes
   * its `key`.
   */
  readonly title?: string | undefined;
}

const MAX_BODY_CHARS = 60_000;
const MAX_FAILURE_BLOCKS = 30;
const MAX_RUN_ERRORS = 20;
const MAX_LOAD_WARNINGS = 10;
const MAX_LISTED_TESTS = 400;
const MAX_FOOTER_TARGETS = 8;
const MAX_FINDINGS = 30;
const MAX_EVIDENCE_PATHS = 4;
const MAX_ASSESSMENT_CHARS = 2_000;
const MAX_GOAL_CHARS = 400;
const MAX_LEFT_OUT_ROWS = 50;
const SITE_URL = 'https://e2e.com';
const IN_TABLE: MarkdownPlace = { table: true };
const TRUNCATED_NOTE = '_Truncated to fit a pull request comment; the full report is in `report.json`._';

interface Entry {
  readonly result: ReportResult;
  readonly final: Outcome;
}

const KIND_RANK: Record<ArtifactKind, number> = { screenshot: 0, video: 1, download: 2, log: 3 };

const ICON: Record<Bucket, string> = { failed: '🔴', interrupted: '⏹️', flaky: '⚠️', skipped: '⏭️', passed: '🟢' };
const WORST_FIRST: readonly Bucket[] = ['failed', 'interrupted', 'flaky', 'skipped', 'passed'];
const COUNT_ORDER: readonly Bucket[] = ['failed', 'interrupted', 'flaky', 'passed', 'skipped'];

function worstBucket(results: readonly ReportResult[]): Bucket {
  const present = new Set(results.map((result) => statusBucket(result.status)));
  return WORST_FIRST.find((key) => present.has(key)) ?? 'passed';
}

function countText(counts: Counters): string {
  return COUNT_ORDER.filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${key}`)
    .join(', ');
}

function pageName(options: MarkdownReportOptions): string {
  const title = options.title?.trim() ?? '';
  return title === '' ? 'e2e' : `e2e ${cell(title, MAX_ID_CHARS)}`;
}

function runIcon(run: ReportRun, results: readonly ReportResult[]): string {
  if (run.status !== 'passed' && run.status !== 'interrupted') return ICON.failed;
  const worst = worstBucket(results);
  if (worst === 'failed') return ICON.failed;
  if (worst === 'interrupted' || run.status === 'interrupted') return ICON.interrupted;
  return ICON.passed;
}

function headline(run: ReportRun, results: readonly ReportResult[], counts: ReadonlyMap<string, number>, options: MarkdownReportOptions): string {
  const summary = countText(tally(results)) || (run.errors.length > 0 ? 'no tests ran' : 'no tests selected');
  const leftOut = totalLeftOut(counts);
  return `### ${runIcon(run, results)} ${pageName(options)}: ${summary}${leftOut === 0 ? '' : `, ${leftOut} left out by filters`}`;
}

function totalLeftOut(counts: ReadonlyMap<string, number>): number {
  return [...counts.values()].reduce((total, count) => total + count, 0);
}

function filterLine(record: ReportFilter, counts: ReadonlyMap<string, number>): string {
  const note = record.note === undefined ? '' : ` (${cell(record.note)})`;
  return `**Filter** ${code(record.name, MAX_ID_CHARS)} ${filterDecision(record.candidates, counts.get(record.name) ?? 0)}${note}`;
}

function changesLine(changes: ReportChanges | undefined): string | undefined {
  if (changes === undefined) return undefined;
  if (changes.base === undefined) return `**Filters** none ran: ${cell(changes.skipped)}`;
  if (changes.skipped !== undefined) return `**Filters** none ran: ${cell(changes.skipped)}`;
  return `**Change** ${plural(changes.files, 'file')} changed since ${code(shortCommit(changes.base))}`;
}

function filtersSection(run: ReportRun, manyTargets: boolean, counts: ReadonlyMap<string, number>): string[] {
  const records = run.filters ?? [];
  const leftOut = run.results.filter((result) => result.skip?.filter !== undefined);
  const withTarget = manyTargets || new Set(leftOut.map((result) => result.targetId)).size > 1;
  const changes = changesLine(run.changes);
  const said = [...(changes === undefined ? [] : [changes]), ...records.map((record) => filterLine(record, counts))];
  const parts = said.length === 0 ? [] : [said.join('  \n')];
  if (leftOut.length === 0) return parts;
  const lines = [row(['Test', 'Filter', 'Reason']), row(['---', '---', '---'])];
  for (const result of leftOut.slice(0, MAX_LEFT_OUT_ROWS)) {
    lines.push(
      row([
        `${fileLabel(result.file, result.targetId, withTarget, IN_TABLE)} › ${testName(result, IN_TABLE)}`,
        code(result.skip?.filter ?? '', MAX_ID_CHARS, IN_TABLE),
        cell(result.skip?.reason ?? '', MAX_CELL_CHARS, IN_TABLE),
      ]),
    );
  }
  if (leftOut.length > MAX_LEFT_OUT_ROWS) lines.push(row([`and ${leftOut.length - MAX_LEFT_OUT_ROWS} more in report.json`, '', '']));
  const summary = `${plural(totalLeftOut(counts), 'test')} left out by filters`;
  return [...parts, ...(parts.length === 0 ? [] : ['']), ['<details>', `<summary>${summary}</summary>`, '', lines.join('\n'), '</details>'].join('\n')];
}

function modelCalls(step: ReportStep): number {
  return step.metrics?.modelCalls ?? 0;
}

function agentTotals(steps: readonly ReportStep[]): { steps: number; replayed: number; calls: number } {
  const agent = steps.filter((step) => step.kind === 'agent');
  return {
    steps: agent.length,
    replayed: agent.filter((step) => step.cache?.mode === 'self-finalized').length,
    calls: agent.reduce((total, step) => total + modelCalls(step), 0),
  };
}

function modelInput(run: ReportRun): { input: number; cached: number } {
  const steps = [
    ...run.results.flatMap((result) => result.attempts.flatMap((attempt) => attempt.steps)),
    ...run.serialGroups.flatMap((group) => group.attempts.flatMap((attempt) => attempt.members.flatMap((member) => member.steps))),
  ];
  let input = 0;
  let cached = 0;
  for (const step of steps) {
    input += step.model?.inputTokens ?? 0;
    cached += step.model?.cacheReadTokens ?? 0;
  }
  return { input, cached };
}

function spendLine(run: ReportRun, entries: readonly Entry[]): string | undefined {
  const totals = agentTotals(entries.flatMap((entry) => entry.final.final.steps));
  if (totals.steps === 0 && run.usage.modelTokens === 0) return undefined;
  const parts = [plural(totals.steps, 'agent step')];
  if (totals.replayed > 0) parts.push(`${totals.replayed} replayed from cache`);
  if (totals.calls > 0) parts.push(plural(totals.calls, 'model call'));
  if (run.usage.modelTokens > 0) {
    const { input, cached } = modelInput(run);
    const share = cached === 0 || input === 0 ? '' : ` (${Math.round((cached / input) * 100)}% cached)`;
    parts.push(`${formatTokens(run.usage.modelTokens)} tokens${share}`);
  }
  if (run.usage.estimatedCostUsd !== undefined) parts.push(formatCost(run.usage.estimatedCostUsd));
  return parts.join(' · ');
}

function evidencePaths(sorted: readonly ReportArtifact[], dir: string): string[] {
  const files = sorted.flatMap((artifact) => (artifact.path === undefined ? [] : [{ artifact, file: path.posix.join(dir, artifact.path) }]));
  const shown = files.slice(0, MAX_EVIDENCE_PATHS).map(({ artifact, file }) => `${artifact.kind} ${code(file)}`);
  if (files.length > shown.length) shown.push(`and ${files.length - shown.length} more`);
  return shown;
}

function evidence(artifacts: readonly ReportArtifact[], options: MarkdownReportOptions): string {
  const hosted = artifacts.flatMap((artifact) => (artifact.url === undefined ? [] : [link(artifact.kind, artifact.url)]));
  const local = artifacts.filter((artifact) => artifact.url === undefined);
  if (local.length === 0) return hosted.join(', ');
  const sorted = local.toSorted((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]);
  const kinds = [...new Set(sorted.map((artifact) => artifact.kind))];
  const { artifactsUrl, artifactsDir } = options;
  if (artifactsUrl !== undefined) return [...kinds.map((kind) => link(kind, artifactsUrl)), ...hosted].join(', ');
  const paths = artifactsDir === undefined ? [] : evidencePaths(sorted, artifactsDir);
  return [...(paths.length === 0 ? kinds : paths), ...hosted].join(', ');
}

function stepClause(steps: readonly ReportStep[], at: { index: number; step: FailedStep }): string {
  const calls = modelCalls(at.step);
  const spent = calls === 0 ? '' : ` and ${plural(calls, 'model call')}`;
  const call = hasAuthoredLabel(at.step) ? `${code(at.step.api, MAX_ID_CHARS)} ${stepLabel(at.step, MAX_PATH_CHARS)}` : code(`${at.step.api} ${at.step.label}`, MAX_PATH_CHARS);
  const on = at.step.actor === undefined ? '' : ` on ${cell(at.step.actor, MAX_ID_CHARS)}`;
  const group = at.step.parent === undefined ? undefined : steps.find((step) => step.index === at.step.parent);
  const within = group === undefined ? '' : ` in ${stepLabel(group, MAX_ID_CHARS)}`;
  return `at step ${at.index + 1} of ${steps.length}${within}${on}: ${call}, after ${formatDuration(at.step.durationMs)}${spent}`;
}

function errorName(error: ReportError): string {
  const phase = error.phase === undefined || error.phase === 'body' ? '' : ` (${collapseText(error.phase)})`;
  return `**${cell(error.code, 128)}**${phase}`;
}

function quotedWords(error: ReportError | undefined, at: FailedStep | undefined): string[] {
  const words: string[] = [];
  if (error !== undefined) {
    const first = error.message.split('\n')[0] ?? '';
    const message = detailLines(error).length > 0 ? first : error.message;
    if (message.trim() !== '' && !(at !== undefined && first === `${at.api} failed`)) words.push(message);
  }
  const said = at?.explanation?.trim() ?? '';
  if (said !== '' && !words.some((word) => word.includes(said))) words.push(said);
  return words.map((word) => `> ${cell(word, MAX_DETAIL_CHARS)}`);
}

function runErrorLine(error: ReportError): string {
  const facts = detailLines(error);
  const message = facts.length > 0 ? (error.message.split('\n')[0] ?? '') : error.message;
  return `> ${[`${errorName(error)} ${cell(message)}`.trim(), ...facts].join(' · ')}`;
}

function failureBlock({ result, final }: Entry, manyTargets: boolean, options: MarkdownReportOptions): string {
  const kind = statusBucket(result.status);
  const told = toldAttempt(result, final);
  const at = failedStepOf(told);
  const error = told.error;
  const name = error === undefined ? `**${cell(result.status, MAX_ID_CHARS)}**` : errorName(error);
  const lead = at === undefined ? name : `${name} ${stepClause(told.steps, at)}`;
  const alike = attemptsLine(result, final);
  const facts = [...detailLines(error), ...(alike === undefined ? [] : [alike]), ...lastTurnLines(at?.step), ...screenLines(told), ...appErrorLines(told)];
  const where = evidence(evidenceOf(told), options);
  const page = options.traces?.get(result.id);
  const about = [sourceText(failureSource(result, told), options.sourceUrl), ...(manyTargets ? [cell(result.targetId, MAX_ID_CHARS)] : [])];
  const tail = [...(where === '' ? [] : [`Evidence: ${where}`]), ...(page === undefined ? [] : [`Trace: ${code(page, MAX_PATH_CHARS)}`])];
  const paragraphs = [
    `**${ICON[kind]} ${testName(result)}**  \n${about.join(' · ')}`,
    lead,
    quotedWords(error, at?.step).join('\n'),
    facts.map((fact) => `- ${fact}`).join('\n'),
    tail.join(' · '),
  ];
  return paragraphs.filter((paragraph) => paragraph !== '').join('\n\n');
}

function fileLabel(file: string, target: string, manyTargets: boolean, place: MarkdownPlace = {}): string {
  return `${cell(file, MAX_PATH_CHARS, place)}${manyTargets ? ` (${cell(target, MAX_ID_CHARS, place)})` : ''}`;
}

function testName(result: ReportResult, place: MarkdownPlace = {}): string {
  return `${result.titlePath.map((part) => cell(part, MAX_TITLE_CHARS, place)).join(' › ')}${repeatSuffix(result.repeat)}`;
}

function flakyFold(entries: readonly Entry[], manyTargets: boolean, options: MarkdownReportOptions): string[] {
  if (entries.length === 0) return [];
  const shown = entries.slice(0, MAX_FAILURE_BLOCKS).map((entry) => failureBlock(entry, manyTargets, options));
  if (entries.length > shown.length) shown.push(`and ${entries.length - shown.length} more`);
  const summary = `${ICON.flaky} ${plural(entries.length, 'flaky test')} passed on a retry`;
  return [['<details>', `<summary>${summary}</summary>`, '', shown.join('\n\n'), '</details>'].join('\n')];
}

function missIcon(group: RepeatGroup): string {
  if (group.unstable) return ICON.flaky;
  return group.runs.some((run) => run.status === 'interrupted') ? ICON.interrupted : ICON.skipped;
}

function repeatsSection(entries: readonly Entry[], manyTargets: boolean): string[] {
  const groups = repeatGroups(entries, ({ result, final }) => ({
    key: `${result.testId}@${result.agent}@${result.targetId}`,
    label: [
      code(result.file, MAX_PATH_CHARS),
      ...(manyTargets ? [`(${cell(result.targetId, MAX_ID_CHARS)})`] : []),
      ...(result.agent === 'default' ? [] : [`as ${cell(result.agent, MAX_ID_CHARS)}`]),
      testName({ ...result, repeat: 0 }),
    ].join(' '),
    run: { repeat: result.repeat, status: result.status, code: final.final.error?.code ?? final.lastFailed?.error?.code },
  }));
  if (groups.length === 0) return [];
  const missed = groups.filter((group) => group.passed < group.runs.length).toSorted((a, b) => Number(b.unstable) - Number(a.unstable));
  return [
    `**Repeats:** ${repeatSummary(groups)}`,
    ...(missed.length === 0 ? [] : ['', ...missed.map((group) => `- ${missIcon(group)} ${group.label}: ${cell(repeatLine(group))}`)]),
  ];
}

interface FileGroup {
  readonly file: string;
  readonly target: string;
  readonly entries: readonly Entry[];
}

function fileGroups(entries: readonly Entry[]): FileGroup[] {
  const groups = new Map<string, Map<string, Entry[]>>();
  for (const entry of entries) {
    const byFile = groups.get(entry.result.targetId) ?? new Map<string, Entry[]>();
    const grouped = byFile.get(entry.result.file);
    if (grouped) grouped.push(entry);
    else byFile.set(entry.result.file, [entry]);
    groups.set(entry.result.targetId, byFile);
  }
  const rows = [...groups].flatMap(([target, byFile]) => [...byFile].map(([file, grouped]) => ({ file, target, entries: grouped })));
  const rank = (group: FileGroup): number => WORST_FIRST.indexOf(worstBucket(group.entries.map((entry) => entry.result)));
  return rows.toSorted((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file) || a.target.localeCompare(b.target));
}

function agentCell(steps: readonly ReportStep[]): string {
  const totals = agentTotals(steps);
  if (totals.steps === 0) return '';
  const parts = [plural(totals.steps, 'step')];
  if (totals.calls > 0) parts.push(plural(totals.calls, 'call'));
  return parts.join(' · ');
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`;
}

function testNote(result: ReportResult, final: Outcome): string {
  if (result.status === 'skipped') return `skipped: ${cell(result.skip?.reason ?? 'skipped', MAX_CELL_CHARS, IN_TABLE)}`;
  const expected = result.attempts.at(-1)?.expectedFailure;
  if (expected?.error !== undefined) {
    return `failed as expected: ${cell(expected.reason, MAX_CELL_CHARS, IN_TABLE)}, ${cell(expected.error.code, MAX_CELL_CHARS, IN_TABLE)}: ${cell(expected.error.message, MAX_CELL_CHARS, IN_TABLE)}`;
  }
  if (result.status !== 'flaky') return '';
  return final.failedAttempts === 0 ? 'its serial group passed on a retry' : `${plural(final.failedAttempts, 'failed attempt')} first`;
}

function testRow({ result, final }: Entry, withAgent: boolean): string {
  const skipped = result.status === 'skipped';
  const note = testNote(result, final);
  const name = `${testName(result, IN_TABLE)}${note === '' ? '' : ` (${note})`}`;
  return row([ICON[statusBucket(result.status)], name, ...(withAgent ? [agentCell(final.final.steps)] : []), skipped ? '' : formatDuration(final.durationMs)]);
}

function fileRow(group: FileGroup, manyTargets: boolean, withAgent: boolean): string {
  const results = group.entries.map((entry) => entry.result);
  const time = formatDuration(group.entries.reduce((total, entry) => total + entry.final.durationMs, 0));
  const agent = withAgent ? [agentCell(group.entries.flatMap((entry) => entry.final.final.steps))] : [];
  return row([ICON[worstBucket(results)], `**${fileLabel(group.file, group.target, manyTargets, IN_TABLE)}** · ${countText(tally(results))}`, ...agent, time]);
}

function allTests(groups: readonly FileGroup[], total: number, manyTargets: boolean): string[] {
  if (total === 0) return [];
  const withAgent = groups.some((group) => group.entries.some((entry) => entry.final.final.steps.some((step) => step.kind === 'agent')));
  const header = ['', 'Test', ...(withAgent ? ['Agent'] : []), 'Time'];
  const lines = [row(header), row(header.map(() => '---'))];
  let budget = MAX_LISTED_TESTS;
  for (const group of groups) {
    if (budget === 0) break;
    const shown = group.entries.slice(0, budget);
    budget -= shown.length;
    lines.push(fileRow(group, manyTargets, withAgent), ...shown.map((entry) => testRow(entry, withAgent)));
  }
  if (total > MAX_LISTED_TESTS) lines.push(row(['', `and ${total - MAX_LISTED_TESTS} more`, ...(withAgent ? [''] : []), '']));
  const files = new Set(groups.map((group) => group.file)).size;
  const summary = `All ${plural(total, 'test')} in ${plural(files, 'file')}`;
  return [['<details>', `<summary>${summary}</summary>`, '', lines.join('\n'), '</details>'].join('\n')];
}

function ranTargets(run: ReportRun, selected: readonly ReportResult[]): readonly ReportTarget[] {
  const ran = new Set(selected.map((result) => result.targetId));
  const targets = run.targets.filter((target) => ran.has(target.id));
  return targets.length === 0 ? run.targets : targets;
}

function footer(run: ReportRun, targets: readonly ReportTarget[], options: MarkdownReportOptions): string[] {
  const duration = run.durationMs ?? Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  const shown = targets.slice(0, MAX_FOOTER_TARGETS).map((target) => cell(target.id, MAX_ID_CHARS));
  if (targets.length > shown.length) shown.push(`and ${targets.length - shown.length} more`);
  const parts = [`Tested by ${link('e2e', SITE_URL)} ${cell(run.runner.version, MAX_ID_CHARS)}`, formatDuration(duration)];
  if (targets.length === 1) parts.push(shown[0] ?? '');
  else if (targets.length > 1) parts.push(`${plural(targets.length, 'target')} (${shown.join(', ')})`);
  if (options.artifactsUrl !== undefined) parts.push(link('run artifacts', options.artifactsUrl));
  return [`<sub>${parts.join(' · ')}</sub>`];
}

function exploreHeadline(run: ReportRun, results: readonly ReportResult[], explore: ReportExplore, options: MarkdownReportOptions): string {
  return `### ${runIcon(run, results)} ${pageName(options)} explore: ${exploreSummary(run, explore)}`;
}

function exploreSummary(run: ReportRun, explore: ReportExplore): string {
  const issues = explore.findings.filter((finding) => finding.kind === 'issue').length;
  const warnings = explore.findings.length - issues;
  const counts = [...(issues > 0 ? [plural(issues, 'issue')] : []), ...(warnings > 0 ? [plural(warnings, 'warning')] : [])];
  if (counts.length > 0) return counts.join(', ');
  if (explore.ended === 'skipped') return 'nothing to explore';
  if (run.status === 'blocked') return 'explored nothing';
  return run.status === 'passed' ? 'no findings' : 'did not finish';
}

function exploreSteps(explore: ReportExplore): string {
  const counts = stepCountParts(explore.steps).map((part) => part.text);
  return [`${explore.steps.length} of ${explore.budgets.maxSteps} steps`, ...counts, ENDED_TEXT[explore.ended]].join(' · ');
}

function findingBlock(finding: ReportExploreFinding, position: number, artifacts: ReadonlyMap<string, ReportArtifact>, options: MarkdownReportOptions): string {
  const where = [...(finding.path === undefined ? [] : [code(finding.path, MAX_TITLE_CHARS)]), ...(finding.step === undefined ? [] : [`step ${finding.step}`])];
  const lines = [
    `${position}. **${SEVERITY_WORDS[finding.severity]} ${finding.kind}** ${cell(finding.title)}${where.length === 0 ? '' : ` · ${where.join(' · ')}`}`,
    `   Expected: ${cell(finding.expected, MAX_DETAIL_CHARS)}`,
    `   Actual: ${cell(finding.actual, MAX_DETAIL_CHARS)}`,
  ];
  if (finding.reproduction.length > 0) {
    lines.push(`   Steps: ${finding.reproduction.map((action, index) => `${index + 1}. ${cell(action, MAX_PATH_CHARS)}`).join(' ')}`);
  }
  const screenshot = finding.artifactId === undefined ? undefined : artifacts.get(finding.artifactId);
  if (screenshot !== undefined) lines.push(`   Evidence: ${evidence([screenshot], options)}`);
  return lines.join('  \n');
}

function findingsSection(run: ReportRun, explore: ReportExplore, options: MarkdownReportOptions): string[] {
  if (explore.findings.length === 0) return [];
  const artifacts = new Map(run.results.flatMap((result) => result.attempts.flatMap((attempt) => attempt.artifacts)).map((artifact) => [artifact.id, artifact]));
  const ordered = orderFindings(explore.findings);
  const blocks = ordered.slice(0, MAX_FINDINGS).map((finding, index) => findingBlock(finding, index + 1, artifacts, options));
  if (ordered.length > blocks.length) blocks.push(`${blocks.length + 1}. and ${ordered.length - blocks.length} more`);
  return ['**Findings**', '', ...blocks];
}

function fit(head: readonly string[], parts: readonly string[], tail: readonly string[]): string {
  const render = (body: readonly string[]): string => `${[...head, ...body, ...tail].join('\n')}\n`;
  let size = render([TRUNCATED_NOTE]).length;
  const kept: string[] = [];
  for (const part of parts) {
    if (size + part.length + 1 > MAX_BODY_CHARS) return render([...kept, TRUNCATED_NOTE]);
    kept.push(part);
    size += part.length + 1;
  }
  return render(kept);
}

function joinSections(sections: readonly (readonly string[])[]): string[] {
  return sections.filter((section) => section.length > 0).flatMap((section, index) => (index === 0 ? [...section] : ['', ...section]));
}

function boundedLoadWarnings(warnings: readonly string[], budget: number): string[][] {
  if (warnings.length === 0 || budget <= 0) return [];
  const cap = Math.min(warnings.length, MAX_LOAD_WARNINGS);
  const overflow = (shown: number): string => `> and ${warnings.length - shown} more overloaded shards in report.json`;
  const blocks: string[][] = [];
  let used = 0;
  for (let index = 0; index < cap; index += 1) {
    const line = `> ⚠️ **Runner load:** ${cell(warnings[index]!)}`;
    const sep = blocks.length === 0 ? 0 : 2;
    const more = warnings.length > index + 1 ? 2 + overflow(index + 1).length : 0;
    if (used + sep + line.length + more > budget) break;
    blocks.push([line]);
    used += sep + line.length;
  }
  if (blocks.length < warnings.length) {
    const summary = overflow(blocks.length);
    const sep = blocks.length === 0 ? 0 : 2;
    if (used + sep + summary.length <= budget) blocks.push([summary]);
  }
  return blocks;
}

/** Renders the run as one markdown page: a pull request comment body, a job summary, or `summary.md`. */
export function renderMarkdownReport(report: Report1Document, options: MarkdownReportOptions = {}): string {
  const run = report.run;
  const explore = run.explore;
  const serialGroups = new Map(run.serialGroups.map((group) => [group.id, group]));
  const selected = run.results.filter((result) => result.selected !== false);
  const entries: Entry[] = selected.map((result) => ({ result, final: outcome(result, serialGroups) }));
  const targets = ranTargets(run, selected);
  const manyTargets = targets.length > 1;
  const leftOut = leftOutTests(run.results);

  const errors = run.errors.slice(0, MAX_RUN_ERRORS).map(runErrorLine);
  if (run.errors.length > errors.length) errors.push(`> and ${run.errors.length - errors.length} more`);
  const notPassed = entries.filter((entry) => explore === undefined || !isExploreVerdict(entry.final, explore));
  const failed = notPassed.filter(({ result }) => statusBucket(result.status) === 'failed');
  const failures = failed.slice(0, MAX_FAILURE_BLOCKS).map((entry) => [failureBlock(entry, manyTargets, options)]);
  if (failed.length > failures.length) failures.push([`and ${failed.length - failures.length} more failed`]);
  const flaky = flakyFold(
    notPassed.filter(({ result }) => statusBucket(result.status) === 'flaky'),
    manyTargets,
    options,
  );

  const spend = spendLine(run, entries);
  const head = [explore === undefined ? headline(run, selected, leftOut, options) : exploreHeadline(run, selected, explore, options), ...(spend === undefined ? [] : [spend]), ''];
  const tail = footer(run, targets, options);
  const exploreIntro =
    explore === undefined
      ? []
      : [
          [
            `**Goal:** ${cell(explore.goal, MAX_GOAL_CHARS)}  `,
            ...(explore.change === undefined
              ? []
              : [`**Change:** ${plural(explore.change.files, 'file')} changed since ${code(shortCommit(explore.change.base))}  `]),
            `**Steps:** ${exploreSteps(explore)}`,
          ],
        ];
  const reserved = joinSections([...exploreIntro, errors, ...failures]);
  const reservedChars = [...head, ...reserved, ...(reserved.length === 0 ? [] : ['']), TRUNCATED_NOTE, ...tail].join('\n').length + 1;
  const loadWarnings = boundedLoadWarnings(systemLoadWarnings(run), MAX_BODY_CHARS - reservedChars - 2);
  const groups = fileGroups(entries);
  const sections =
    explore === undefined
      ? [errors, ...loadWarnings, ...failures, flaky, repeatsSection(entries, manyTargets), filtersSection(run, manyTargets, leftOut), allTests(groups, selected.length, manyTargets)]
      : [
          ...exploreIntro,
          errors,
          ...loadWarnings,
          ...failures,
          flaky,
          findingsSection(run, explore, options),
          explore.summary === undefined ? [] : ['**Assessment**', '', cell(explore.summary, MAX_ASSESSMENT_CHARS)],
        ];
  const body = joinSections(sections);
  return fit(head, body.length === 0 ? [] : [...body, ''], tail);
}

/** Options of the built-in `markdown` reporter. */
export interface MarkdownReporterOptions {
  /** Where the page goes, from the project root; `summary.md` in the output directory by default. */
  readonly outputFile?: string;
}

/**
 * The built-in `markdown` reporter: the report as one markdown page in
 * `summary.md` beside `report.json`, with evidence listed as paths from the
 * project root, for a reader with the checkout in front of it: a pull
 * request description, a coding agent's handoff, a wiki page. Each failure
 * block links to the trace page the runner wrote for it in the test's
 * directory under `results/`. Writes nothing when the report itself was not
 * written.
 */
export function markdown(options: MarkdownReporterOptions = {}): Reporter {
  return builtinFile('markdown', (run) => ({
    path: options.outputFile ?? path.join(run.outputDir, 'summary.md'),
    content: renderMarkdownReport(run.report, { artifactsDir: posixRelative(run.projectRoot, run.artifactsRoot), traces: run.traces }),
    label: 'Markdown',
  }));
}
