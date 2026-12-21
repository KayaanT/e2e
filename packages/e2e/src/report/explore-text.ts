import type { ReportExplore, ReportExploreFinding, ReportExploreStep } from './build.ts';

export const SEVERITY_WORDS: Record<ReportExploreFinding['severity'], string> = {
  5: 'critical',
  4: 'high',
  3: 'medium',
  2: 'low',
  1: 'trivial',
};

export const ENDED_TEXT: Record<ReportExplore['ended'], string> = {
  finished: 'the agent covered the goal',
  skipped: 'the change has nothing a user can see',
  'step-limit': 'the step limit was reached',
  time: 'the time budget ran out',
  stuck: 'steps kept failing',
  aborted: 'the run was cut short',
};

export function orderFindings(findings: readonly ReportExploreFinding[]): ReportExploreFinding[] {
  return findings.toSorted(
    (a, b) => Number(a.kind === 'warning') - Number(b.kind === 'warning') || b.severity - a.severity || a.index - b.index,
  );
}

export function stepCountParts(steps: readonly ReportExploreStep[]): { readonly status: ReportExploreStep['status']; readonly text: string }[] {
  const counts: Record<ReportExploreStep['status'], number> = { passed: 0, failed: 0, blocked: 0, exhausted: 0 };
  for (const step of steps) counts[step.status] += 1;
  return [
    ...(counts.passed > 0 ? [{ status: 'passed' as const, text: `${counts.passed} passed` }] : []),
    ...(counts.failed > 0 ? [{ status: 'failed' as const, text: `${counts.failed} failed` }] : []),
    ...(counts.exhausted > 0 ? [{ status: 'exhausted' as const, text: `${counts.exhausted} ended at their limit` }] : []),
    ...(counts.blocked > 0 ? [{ status: 'blocked' as const, text: `${counts.blocked} blocked` }] : []),
  ];
}
