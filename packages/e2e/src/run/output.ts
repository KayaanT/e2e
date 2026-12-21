import path from 'node:path';

export interface OutputLayout {
  readonly report: string;
  readonly aiTrace: string;
  readonly timings: string;
  readonly withReruns: string;
  readonly sinceLastRun: string;
  readonly results: string;
  readonly sessions: string;
  readonly videos: (sessionId: string) => string;
}

export function outputLayout(output: string): OutputLayout {
  return {
    report: path.join(output, 'report.json'),
    aiTrace: path.join(output, 'ai-trace.json'),
    timings: path.join(output, 'timings.json'),
    withReruns: path.join(output, 'report-with-reruns.json'),
    sinceLastRun: path.join(output, 'since-last-run.json'),
    results: path.join(output, 'results'),
    sessions: path.join(output, 'sessions'),
    videos: (sessionId) => path.join(output, 'videos', sessionId),
  };
}
