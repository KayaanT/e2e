import type { Report } from 'e2e';
import type { ReportMedia, ReportPayload } from '../src/payload.ts';

type Run = Report['run'];
export type Result = Run['results'][number];
type Attempt = Result['attempts'][number];
export type Step = Attempt['steps'][number];
export type Artifact = Attempt['artifacts'][number];
export type ReportError = NonNullable<Attempt['error']>;
export type ResultStatus = Result['status'];
type SerialGroup = Run['serialGroups'][number];

export interface AttemptView {
  readonly index: number;
  readonly cutRetry?: boolean;
  readonly status: Attempt['status'] | 'skipped';
  readonly durationMs: number;
  readonly startedAt: string;
  readonly error: ReportError | undefined;
  readonly secondaryErrors: readonly ReportError[];
  readonly steps: readonly Step[];
  readonly appLog: NonNullable<Attempt['appLog']>;
  readonly failure: Attempt['failure'];
  readonly artifacts: readonly Artifact[];
  readonly environment: Attempt['environment'];
}

export interface ReportModel {
  readonly run: Run;
  readonly media: ReportMedia;
  readonly results: readonly Result[];
  readonly attempts: (result: Result) => readonly AttemptView[];
  readonly targetIds: ReadonlySet<string>;
  readonly resultsDir: string;
  readonly traces: Readonly<Record<string, string>>;
  readonly sources: ReportPayload['sources'];
}

export function readPayload(): ReportPayload | undefined {
  const embedded = (globalThis as { e2eReportPayload?: unknown }).e2eReportPayload;
  return typeof embedded === 'object' && embedded !== null ? (embedded as ReportPayload) : undefined;
}

export function buildModel(payload: ReportPayload): ReportModel {
  const { run } = payload.report;
  const groups = new Map(run.serialGroups.map((group) => [group.id, group]));
  const results = run.results.filter((result) => result.selected || result.skip?.filter !== undefined);
  return {
    run,
    media: payload.media,
    results,
    attempts: (result) => attemptViews(result, groups),
    targetIds: new Set(results.map((result) => result.targetId)),
    resultsDir: payload.resultsDir,
    traces: payload.traces,
    sources: payload.sources,
  };
}

function attemptViews(result: Result, groups: ReadonlyMap<string, SerialGroup>): AttemptView[] {
  if (result.serialGroupId === undefined) {
    return result.attempts.map((attempt) => ({
      index: attempt.index,
      status: attempt.status,
      durationMs: attempt.durationMs,
      startedAt: attempt.startedAt,
      error: attempt.error,
      secondaryErrors: attempt.secondaryErrors,
      steps: attempt.steps,
      appLog: attempt.appLog ?? [],
      failure: attempt.failure,
      artifacts: attempt.artifacts,
      environment: attempt.environment,
    }));
  }
  return (groups.get(result.serialGroupId)?.attempts ?? []).map((attempt) => {
    const member = attempt.members.find((candidate) => candidate.testId === result.testId);
    const hideGroupError = member?.status === 'passed' || (member?.status === 'skipped' && member.skip?.cause !== 'hook-failed');
    return {
      index: attempt.index,
      cutRetry: attempt.cutRetry ?? (attempt.index > 0 && attempt.status === 'interrupted'),
      status: member?.status ?? attempt.status,
      durationMs: member?.durationMs ?? 0,
      startedAt: member?.startedAt ?? attempt.startedAt,
      error: member?.error ?? (hideGroupError ? undefined : attempt.error),
      secondaryErrors: [...(member?.secondaryErrors ?? []), ...attempt.secondaryErrors],
      steps: member?.steps ?? [],
      appLog: member?.appLog ?? [],
      failure: member?.failure,
      artifacts: attempt.artifacts,
      environment: attempt.environment,
    };
  });
}

export function verdictAttempt(result: Result, attempts: readonly AttemptView[]): AttemptView | undefined {
  const failed = result.status === 'failed' || result.status === 'timed-out';
  const reached = (status: AttemptView['status']) => (failed ? status === 'failed' || status === 'timed-out' : status === result.status);
  return attempts.findLast((attempt) => !attempt.cutRetry && reached(attempt.status)) ?? attempts.at(-1);
}

export const STATUS_FILTERS = {
  all: () => true,
  failed: (status: ResultStatus) => status === 'failed' || status === 'timed-out',
  flaky: (status: ResultStatus) => status === 'flaky',
  passed: (status: ResultStatus) => status === 'passed',
  skipped: (status: ResultStatus) => status === 'skipped',
  interrupted: (status: ResultStatus) => status === 'interrupted',
} as const satisfies Record<string, (status: ResultStatus) => boolean>;

export type StatusFilter = keyof typeof STATUS_FILTERS;

export function isStatusFilter(value: string | null): value is StatusFilter {
  return value !== null && Object.hasOwn(STATUS_FILTERS, value);
}

const STATUS_RANK: Record<ResultStatus, number> = { failed: 0, 'timed-out': 0, flaky: 1, interrupted: 2, passed: 3, skipped: 4 };

export function byStatus(a: Result, b: Result): number {
  return STATUS_RANK[a.status] - STATUS_RANK[b.status];
}

export function testTitle(result: Result): string {
  return `${result.titlePath.join(' › ')}${repeatSuffix(result)}`;
}

export function repeatSuffix(result: Result): string {
  return result.repeat === undefined || result.repeat === 0 ? '' : ` (repeat #${result.repeat})`;
}

export function matchesSearch(result: Result, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/u).filter((word) => word !== '');
  if (words.length === 0) return true;
  const agent = result.agent === 'default' ? [] : [result.agent];
  const haystack = [testTitle(result), result.file, result.targetId, ...agent, ...result.tags].join(' ').toLowerCase();
  return words.every((word) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replaceAll(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')}`, 'u').test(haystack));
}

export function onTarget(results: readonly Result[], target: string | undefined): readonly Result[] {
  return target === undefined ? results : results.filter((result) => result.targetId === target);
}

export function selectedTarget(targetIds: ReadonlySet<string>, value: string | null | undefined): string | undefined {
  return value != null && targetIds.size > 1 && targetIds.has(value) ? value : undefined;
}

export interface LoadWarning {
  readonly shard?: number;
  readonly text: string;
}

export function loadWarnings(run: Run): LoadWarning[] {
  const own = run.systemLoad?.warning === undefined ? [] : [{ text: run.systemLoad.warning }];
  const shards = (run.merge?.shards ?? []).flatMap(({ index, systemLoad }) => (systemLoad?.warning === undefined ? [] : [{ shard: index, text: systemLoad.warning }]));
  return [...own, ...shards];
}

export function statusTabs(counts: Readonly<Record<StatusFilter, number>>, active: StatusFilter): StatusFilter[] {
  return (Object.keys(STATUS_FILTERS) as StatusFilter[]).filter((name) => name === 'all' || counts[name] > 0 || name === active);
}

export function artifactUrl(artifact: Artifact, media: ReportMedia): string | undefined {
  if (media.mode === 'none') return undefined;
  if (artifact.path !== undefined) {
    if (media.mode === 'embed') return embeddedUrl(artifact.path, media.files);
    const segments = [...media.base.split('/'), ...artifact.path.split('/')].filter((segment) => segment !== '');
    return segments.map((segment) => (segment === '..' ? segment : encodeURIComponent(segment))).join('/');
  }
  if (artifact.url !== undefined && /^https?:\/\//iu.test(artifact.url)) return artifact.url;
  return undefined;
}

const blobUrls = new Map<string, string>();

function embeddedUrl(artifactPath: string, files: Readonly<Record<string, string>>): string | undefined {
  const cached = blobUrls.get(artifactPath);
  if (cached !== undefined) return cached;
  const dataUrl = Object.hasOwn(files, artifactPath) ? files[artifactPath] : undefined;
  const match = dataUrl === undefined ? null : /^data:([^;,]+);base64,/u.exec(dataUrl);
  if (dataUrl === undefined || match === null) return undefined;
  try {
    const binary = atob(dataUrl.slice(match[0].length));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const url = URL.createObjectURL(new Blob([bytes], { type: match[1] ?? '' }));
    blobUrls.set(artifactPath, url);
    return url;
  } catch {
    return dataUrl;
  }
}

export interface TimedVideo {
  readonly artifact: Artifact;
  readonly url: string;
  readonly startsAt: number;
}

export function timedVideos(artifacts: readonly Artifact[], media: ReportMedia): TimedVideo[] {
  const videos = artifacts.flatMap((artifact) => {
    const url = artifact.kind === 'video' ? artifactUrl(artifact, media) : undefined;
    return url === undefined || artifact.startedAt === undefined ? [] : [{ artifact, url, startsAt: Date.parse(artifact.startedAt) }];
  });
  return videos.toSorted((a, b) => a.startsAt - b.startsAt);
}

export function videoName(video: TimedVideo, videos: readonly TimedVideo[]): string {
  const { actor } = video.artifact;
  const own = videos.filter((candidate) => candidate.artifact.actor === actor);
  const part = own.length > 1 ? ` part ${own.indexOf(video) + 1}` : '';
  if (actor !== undefined) return `${actor}${part}`;
  return own.length === videos.length ? part.trim() : `test${part}`;
}

export function videoPosition(step: Step, videos: readonly TimedVideo[]): { readonly video: number; readonly seconds: number } | undefined {
  const at = Date.parse(step.startedAt);
  const ofSession = (video: TimedVideo): boolean => video.artifact.actor === step.actor;
  const index = videos.findLastIndex((video) => ofSession(video) && video.startsAt <= at);
  if (index !== -1) return { video: index, seconds: (at - (videos[index]?.startsAt ?? at)) / 1000 };
  const first = videos.findIndex(ofSession);
  return first !== -1 && at < (videos[first]?.startsAt ?? 0) ? { video: first, seconds: 0 } : undefined;
}

export function stepDepths(steps: readonly Step[]): (step: Step) => number {
  const depths = new Map<number, number>();
  for (const step of steps) depths.set(step.index, step.parent === undefined ? 0 : (depths.get(step.parent) ?? 0) + 1);
  return (step) => depths.get(step.index) ?? 0;
}

export function stepCall(step: Step): string {
  return step.actor === undefined ? step.api : `${step.actor} › ${step.api}`;
}

export function formatDuration(ms: number): string {
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded}ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function formatClock(seconds: number): string {
  const tenths = Math.floor(seconds * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  const hundreds = Math.round(tokens / 100);
  if (hundreds < 10_000) return `${(hundreds / 10).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}
