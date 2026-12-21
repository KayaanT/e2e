import { GRAMMAR_ACTION_NAMES, GRAMMAR_TOOL_NAMES, HARNESS_TOOL_NAMES, MCP_SESSION_SURFACE, PROJECT_TOOL_EVENT_PREFIX } from '@e2e-dev/core/lib/agent/action-names';
import { compareStrings } from '@e2e-dev/core/lib/internal/ids';
import { modelLabel } from '@e2e-dev/core/lib/config/agent';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';
import type { ResolvedRunConfig } from '../config/resolve-run.ts';
import type { McpClient } from '../mcp/server.ts';
import type { McpSessionSummary } from '../session/usage.ts';
import { builtinId } from '../report/builtin-id.ts';
import type { Report1Document, ReportError, ReportExplore, ReportStep, ReportUsage } from '../report/build.ts';
import { memberRan } from '../run/records.ts';
import { STEP_KINDS } from '@e2e-dev/core/lib/run/step-event';
import type { JsonValue } from '@e2e-dev/core/lib/types';
import { failureKind } from './failure-kind.ts';
import type { TelemetryEvent } from './session-event.ts';
import { errorCodeToken, plainToken } from './token.ts';

export { cliSessionEvent, EVENT_CLI_SESSION } from './session-event.ts';

export const EVENT_RUN_COMPLETED = 'e2e_run_completed';
const EVENT_INIT_COMPLETED = 'e2e_init_completed';
export const EVENT_UPGRADE_COMPLETED = 'e2e_upgrade_completed';
export const EVENT_MCP_SESSION = 'e2e_mcp_session';
export const EVENT_LIVE_SESSION = 'e2e_session';

export type InitResult =
  | 'scaffolded'
  | 'already-initialized'
  | 'cancelled'
  | 'install-failed'
  | 'not-interactive'
  | 'invalid-project'
  | 'example-failed';

export interface InitOutcome {
  readonly result: InitResult;
  readonly yes: boolean;
  readonly example: string | null;
  readonly existingConfig: boolean;
  readonly engine: string | null;
  readonly gateway: string | null;
  readonly skill: boolean;
  readonly mcp: boolean;
  readonly ci: string | null;
  readonly install: boolean;
}

export type UpgradeResult =
  | 'upgraded'
  | 'up-to-date'
  | 'dry-run'
  | 'no-project'
  | 'invalid-project'
  | 'linked'
  | 'unknown-target'
  | 'incompatible'
  | 'registry-failed'
  | 'install-failed';

export interface UpgradeOutcome {
  readonly result: UpgradeResult;
  readonly target: { readonly kind: 'version' } | { readonly kind: 'tag'; readonly tag: string };
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
  readonly manager: string | null;
  readonly siblings: readonly string[];
  readonly moved: number;
  readonly linked: number;
}

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;
const UPGRADE_TAGS: ReadonlySet<string> = new Set(['latest', 'nightly', 'canary', 'beta']);
const SIBLING_SCOPE = '@e2e-dev/';
const MAX_ERROR_CODES = 20;

export function initCompletedEvent(outcome: InitOutcome): TelemetryEvent {
  return {
    name: EVENT_INIT_COMPLETED,
    properties: {
      result: outcome.result,
      yes: outcome.yes,
      example: outcome.example,
      existing_config: outcome.existingConfig,
      engine: outcome.engine,
      gateway: outcome.gateway,
      skill: outcome.skill,
      mcp: outcome.mcp,
      ci: outcome.ci,
      install: outcome.install,
    },
  };
}

function upgradeTarget(target: UpgradeOutcome['target']): string {
  if (target.kind === 'version') return 'version';
  return UPGRADE_TAGS.has(target.tag) ? target.tag : 'other';
}

export function upgradeCompletedEvent(outcome: UpgradeOutcome): TelemetryEvent {
  const version = (value: string | null): string | null => (value !== null && SEMVER.test(value) ? value : null);
  const from = version(outcome.fromVersion);
  const to = version(outcome.toVersion);
  return {
    name: EVENT_UPGRADE_COMPLETED,
    properties: {
      result: outcome.result,
      target: upgradeTarget(outcome.target),
      from_version: from,
      to_version: to,
      prerelease: to === null ? null : to.split('+')[0]!.includes('-'),
      manager: outcome.manager === null ? null : plainToken(outcome.manager),
      siblings: unique(outcome.siblings.map((name) => (name.startsWith(SIBLING_SCOPE) ? plainToken(name.slice(SIBLING_SCOPE.length)) : 'other'))),
      packages_moved: outcome.moved,
      packages_linked: outcome.linked,
    },
  };
}

function splitModel(model: { readonly provider: string; readonly model: string }): { provider: string; id: string } {
  const separator = model.model.indexOf('/');
  if (separator <= 0) return { provider: model.provider, id: model.model };
  return { provider: plainToken(model.model.slice(0, separator)), id: model.model.slice(separator + 1) };
}

function engineLabel(engine: { readonly name: string; readonly version: string }): string {
  const name = plainToken(engine.name);
  if (name === 'other') return name;
  return `${name}@${SEMVER.test(engine.version) ? engine.version : 'unversioned'}`;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].toSorted();
}

function sortedCounts(counts: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].toSorted(([a], [b]) => compareStrings(a, b)));
}

interface ReportScope {
  readonly steps?: readonly ReportStep[];
  readonly error?: ReportError | undefined;
  readonly secondaryErrors: readonly ReportError[];
}

function* scopes(report: Report1Document): Generator<ReportScope> {
  for (const result of report.run.results) yield* result.attempts;
  for (const group of report.run.serialGroups) {
    for (const attempt of group.attempts) {
      yield attempt;
      yield* attempt.members;
    }
  }
}

function testSteps(report: Report1Document): ReportStep[][] {
  const tests: ReportStep[][] = report.run.results
    .filter((result) => result.attempts.length > 0)
    .map((result) => result.attempts.flatMap((attempt) => attempt.steps));
  for (const group of report.run.serialGroups) {
    const members = new Map<number, ReportStep[]>();
    for (const attempt of group.attempts) {
      for (const member of attempt.members) {
        if (!memberRan(member)) continue;
        members.set(member.index, [...(members.get(member.index) ?? []), ...member.steps]);
      }
    }
    tests.push(...members.values());
  }
  return tests;
}

const AGENT_APIS = ['agent.act', 'agent.assert', 'agent.extract', 'agent.waitFor'] as const;

function agentStepsByApi(steps: readonly ReportStep[]): Record<string, number> {
  return Object.fromEntries(
    AGENT_APIS.map((api): [string, number] => [
      `steps_agent_${api.slice('agent.'.length).toLowerCase()}`,
      steps.filter((step) => step.kind === 'agent' && step.api === api).length,
    ]),
  );
}

function modelCallsByApi(steps: readonly ReportStep[]): Record<string, number> {
  return Object.fromEntries(
    AGENT_APIS.map((api): [string, number] => [
      `model_calls_${api.slice('agent.'.length).toLowerCase()}`,
      steps.reduce((total, step) => total + (step.kind === 'agent' && step.api === api ? (step.model?.calls ?? 0) : 0), 0),
    ]),
  );
}

type TestCacheTier = 'code-only' | 'replayed' | 'assisted' | 'live';

function testCacheTier(steps: readonly ReportStep[]): TestCacheTier {
  const agent = steps.filter((step) => step.kind === 'agent');
  if (agent.length === 0) return 'code-only';
  if (agent.every((step) => step.cache?.mode === 'self-finalized')) return 'replayed';
  return agent.some((step) => step.cache?.mode === 'self-finalized' || step.cache?.mode === 'agent-concluded') ? 'assisted' : 'live';
}

function testsByCacheTier(tests: readonly (readonly ReportStep[])[]): Record<string, number> {
  const tiers = tests.map(testCacheTier);
  const count = (tier: TestCacheTier) => tiers.filter((candidate) => candidate === tier).length;
  return {
    tests_code_only: count('code-only'),
    tests_replayed: count('replayed'),
    tests_assisted: count('assisted'),
    tests_live: count('live'),
  };
}

function cacheReasons(steps: readonly ReportStep[], mode: 'missed' | 'agent-concluded'): Record<string, number> {
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (step.cache?.mode !== mode || step.cache.reason === undefined) continue;
    const reason = plainToken(step.cache.reason);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return sortedCounts(counts);
}

function errorsOf(scope: ReportScope): ReportError[] {
  return [
    ...(scope.error === undefined ? [] : [scope.error]),
    ...(scope.steps ?? []).flatMap((step) => (step.error === undefined ? [] : [step.error])),
    ...scope.secondaryErrors,
  ];
}

const GRAMMAR_ACTIONS: ReadonlySet<string> = new Set(GRAMMAR_ACTION_NAMES);

function agentActions(steps: readonly ReportStep[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (step.kind !== 'agent') continue;
    for (const event of step.events) {
      if (event.kind !== 'engine' || event.name === undefined) continue;
      const fallback = event.name.startsWith(PROJECT_TOOL_EVENT_PREFIX) ? 'tool' : 'other';
      const name = GRAMMAR_ACTIONS.has(event.name) ? event.name : fallback;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return sortedCounts(counts);
}

function costSource(usage: ReportUsage, modelCalls: number): 'provider' | 'none' | null {
  if (usage.estimatedCostUsd !== undefined) return 'provider';
  return modelCalls > 0 ? 'none' : null;
}

export interface RunContext {
  readonly command: string;
  readonly flags: readonly string[];
  readonly config: ResolvedRunConfig | undefined;
}

function configFeatures(config: ResolvedRunConfig): Record<string, JsonValue> {
  const agents = [...config.agents.values()];
  return {
    config_workers: config.workers,
    config_retries: config.retries,
    config_agents: config.agents.size,
    config_custom_executor: agents.some((agent) => agent.executor !== undefined),
    config_separate_judge: agents.some(
      (agent) => agent.judge !== undefined && (agent.model === undefined || modelLabel(agent.judge) !== modelLabel(agent.model)),
    ),
    config_project_tools: new Set(agents.flatMap((agent) => Object.keys(agent.tools))).size,
    config_credentials: config.credentials.size,
    config_secrets: config.secrets.size,
    config_cache_mode: config.cache.mode,
    config_cache_store: config.cache.store === undefined ? 'file' : 'custom',
    config_cache_strict: config.cache.strict !== false,
    config_reporters: unique(config.reporters.flatMap((reporter) => builtinId(reporter) ?? [])),
    config_custom_reporters: config.reporters.filter((reporter) => builtinId(reporter) === undefined).length,
    config_filters: config.filters.length,
    config_artifact_store: config.artifactStore !== undefined,
    config_trace_modes: unique(config.targets.map((target) => target.trace.mode)),
    config_video_modes: unique(config.targets.map((target) => target.video.mode)),
    config_app_commands: config.targets.filter((target) => target.app.command !== undefined).length,
    config_environments: unique(config.targets.map((target) => target.app.environment)),
  };
}

const EXPLORE_STEP_STATUSES = ['passed', 'failed', 'blocked', 'exhausted'] as const;
const SEVERITIES = [1, 2, 3, 4, 5] as const;

function exploreProperties(explore: ReportExplore): Record<string, JsonValue> {
  return {
    explore_ended: explore.ended,
    explore_max_steps: explore.budgets.maxSteps,
    explore_timeout_ms: explore.budgets.timeoutMs,
    explore_steps: explore.steps.length,
    ...Object.fromEntries(
      EXPLORE_STEP_STATUSES.map((status): [string, number] => [`explore_steps_${status}`, explore.steps.filter((step) => step.status === status).length]),
    ),
    explore_assessed: explore.summary !== undefined,
    explore_issues: explore.findings.filter((finding) => finding.kind === 'issue').length,
    explore_warnings: explore.findings.filter((finding) => finding.kind === 'warning').length,
    explore_findings_by_severity: Object.fromEntries(
      SEVERITIES.map((severity): [string, number] => [String(severity), explore.findings.filter((finding) => finding.severity === severity).length]),
    ),
  };
}

export function runCompletedEvent(report: Report1Document, context: RunContext): TelemetryEvent {
  const { run } = report;
  const recorded = [...scopes(report)];
  const steps = recorded.flatMap((scope) => scope.steps ?? []);
  const models = steps.flatMap((step) => (step.model === undefined ? [] : [step.model]));
  const first = models[0];
  const firstModel = first === undefined ? undefined : splitModel(first);
  const errors = [...run.errors, ...recorded.flatMap(errorsOf)];
  const primary = errors[0];
  const attempts = [...run.results, ...run.serialGroups].map((unit) => unit.attempts.length);
  const tests = testSteps(report);

  return {
    name: EVENT_RUN_COMPLETED,
    at: run.finishedAt,
    properties: {
      command: context.command,
      status: run.status,
      exit_code: run.exitCode,
      duration_ms: run.durationMs ?? null,
      flags: [...context.flags],
      tests_discovered: run.summary.discovered,
      tests_selected: run.summary.selected,
      tests_executed: run.summary.executed,
      tests_passed: run.summary.passed,
      tests_failed: run.summary.failed,
      tests_interrupted: run.summary.interrupted,
      tests_flaky: run.summary.flaky,
      tests_skipped: run.summary.skipped,
      tests_failed_as_expected: run.results.filter((result) => result.attempts.at(-1)?.expectedFailure?.error !== undefined).length,
      filters_run: run.filters?.length ?? 0,
      filters_timed_out: run.filters?.filter((record) => record.outcome === 'timed-out').length ?? 0,
      filters_failed: run.filters?.filter((record) => record.outcome === 'failed').length ?? 0,
      filters_skipped: run.changes?.skipped !== undefined,
      filters_changed_files: run.changes?.files ?? 0,
      tests_left_out_by_filters: run.filters?.reduce((total, record) => total + record.excluded, 0) ?? 0,
      attempts_total: attempts.reduce((total, count) => total + count, 0),
      tests_retried: attempts.filter((count) => count > 1).length,
      targets: run.targets.length,
      platforms: unique(run.targets.map((target) => plainToken(target.platform))),
      engines: unique(run.targets.map((target) => engineLabel(target.engine))),
      steps_total: steps.length,
      ...Object.fromEntries(
        STEP_KINDS.map((kind): [string, number] => [`steps_${kind}`, steps.filter((step) => step.kind === kind).length]),
      ),
      ...agentStepsByApi(steps),
      tests_with_agent_steps: tests.filter((test) => test.some((step) => step.kind === 'agent')).length,
      tests_with_act: tests.filter((test) => test.some((step) => step.kind === 'agent' && step.api === 'agent.act')).length,
      agent_steps_replayed: steps.filter((step) => step.cache?.mode === 'self-finalized').length,
      agent_steps_partial: steps.filter((step) => step.cache?.mode === 'agent-concluded').length,
      agent_steps_missed: steps.filter((step) => step.cache?.mode === 'missed').length,
      agent_steps_uncached: steps.filter((step) => step.kind === 'agent' && step.api === 'agent.act' && step.cache === undefined).length,
      agent_miss_reasons: cacheReasons(steps, 'missed'),
      agent_handoff_reasons: cacheReasons(steps, 'agent-concluded'),
      ...testsByCacheTier(tests),
      agent_steps_vision: steps.filter((step) => step.visionInput === true).length,
      agent_actions: agentActions(steps),
      model_gateway: first?.provider ?? null,
      model_provider: firstModel?.provider ?? null,
      model_id: firstModel === undefined ? null : plainToken(firstModel.id),
      model_calls: models.reduce((total, model) => total + model.calls, 0),
      ...modelCallsByApi(steps),
      model_tokens: run.usage.modelTokens,
      model_cached_tokens: run.usage.modelCachedTokens ?? null,
      estimated_cost_usd: run.usage.estimatedCostUsd ?? null,
      cost_source: costSource(run.usage, models.length),
      artifact_bytes: run.usage.artifactBytes,
      errors: run.errors.length,
      primary_error_code: primary === undefined ? null : errorCodeToken(primary.code),
      error_codes: unique(errors.map((error) => errorCodeToken(error.code))).slice(0, MAX_ERROR_CODES),
      error_kinds: unique(errors.flatMap(failureKind)).slice(0, MAX_ERROR_CODES),
      ...(context.config === undefined ? {} : configFeatures(context.config)),
      ...(run.explore === undefined ? {} : exploreProperties(run.explore)),
    },
  };
}

const SESSION_TOOLS: ReadonlySet<string> = new Set([
  ...GRAMMAR_TOOL_NAMES,
  ...[...HARNESS_TOOL_NAMES].flatMap(([name, surface]) => (surface === MCP_SESSION_SURFACE ? [name] : [])),
]);

export function mcpSessionEvent(summary: McpSessionSummary, client: McpClient | undefined): TelemetryEvent {
  return {
    name: EVENT_MCP_SESSION,
    properties: {
      client: client === undefined ? null : plainToken(client.name),
      client_version: client === undefined ? null : plainToken(client.version),
      ...sessionProperties(summary),
    },
  };
}

export function liveSessionEvent(summary: McpSessionSummary): TelemetryEvent {
  return { name: EVENT_LIVE_SESSION, properties: sessionProperties(summary) };
}

function unsecret(value: string, fallback: string): string {
  return processSecrets.redact(value) === value ? value : fallback;
}

function sessionProperties(summary: McpSessionSummary): Record<string, JsonValue> {
  const calls = new Map<string, number>();
  for (const [name, count] of summary.toolCalls) {
    const key = SESSION_TOOLS.has(name) ? name : 'other';
    calls.set(key, (calls.get(key) ?? 0) + count);
  }
  if (summary.projectToolCalls > 0) calls.set('tool', summary.projectToolCalls);
  const codes = new Map<string, number>();
  for (const [code, count] of summary.errorCodes) {
    const key = unsecret(errorCodeToken(code), 'OTHER');
    codes.set(key, (codes.get(key) ?? 0) + count);
  }
  const engine = summary.engine === undefined ? null : unsecret(engineLabel(summary.engine), 'other');
  const platform = summary.platform === undefined ? null : unsecret(plainToken(summary.platform), 'other');
  const openErrorCode = summary.openErrorCode === undefined ? null : unsecret(errorCodeToken(summary.openErrorCode), 'OTHER');
  return {
    outcome: summary.outcome,
    ended_by: summary.endedBy ?? null,
    error_code: openErrorCode,
    platform,
    engine,
    headed: summary.headed,
    attached: summary.attached,
    duration_ms: Math.max(0, Math.round(summary.durationMs)),
    sessions_open: summary.concurrent,
    calls_total: [...calls.values()].reduce((total, count) => total + count, 0),
    calls_failed: summary.failedCalls,
    calls: sortedCounts(calls),
    error_codes: sortedCounts(new Map([...codes].toSorted(([a], [b]) => compareStrings(a, b)).slice(0, MAX_ERROR_CODES))),
  };
}
