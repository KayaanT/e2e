import type { ReportExplore, ReportExploreFinding, ReportExploreStep } from '../report/build.ts';

export interface ExploreBudgets {
  readonly maxSteps: number;
  readonly timeoutMs: number;
}

/** A step as opened: title and charter bounded to the report's ceilings, which is what the step runs with. */
export type OpenedStep = Pick<ReportExploreStep, 'index' | 'title' | 'instruction'>;

export type ExploreProgress =
  | { readonly phase: 'started'; readonly goal: string; readonly budgets: ExploreBudgets }
  | { readonly phase: 'planning'; readonly closing: boolean }
  | { readonly phase: 'step-started'; readonly step: OpenedStep }
  | { readonly phase: 'step-finished'; readonly step: ReportExploreStep }
  | { readonly phase: 'finding'; readonly finding: ReportExploreFinding }
  | { readonly phase: 'finished'; readonly ended: ReportExplore['ended']; readonly summary?: string | undefined };

export type ExploreListener = (progress: ExploreProgress) => void;
