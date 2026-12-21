import path from 'node:path';
import picocolors from 'picocolors';
import { codeFrame } from '../report/code-frame.ts';
import { nestingMarks } from '../report/failure-text.ts';
import { formatTime } from '../report/format.ts';
import { plural } from '../report/markdown-text.ts';
import { testLocation, type StandaloneTest, type StandaloneTestOutcome } from '../run/standalone-test.ts';
import type { StepRecord } from '@e2e-dev/core/lib/run/steps';
import { sessionHints, type SessionGateway } from '../session-tools/surface.ts';

const plain = picocolors.createColors(false);
const MAX_STEPS = 15;
const FRAME_CHARS = 160;

const STATUS_TEXT: Record<StandaloneTestOutcome['status'], string> = {
  passed: 'passed',
  failed: 'failed',
  'timed-out': 'timed out',
  skipped: 'skipped itself',
  interrupted: 'was interrupted',
};

const STEP_GLYPH: Record<StepRecord['status'], string> = { passed: '✓', failed: '✗', blocked: '✗', 'timed-out': '✗', cancelled: '\u2013' };

export function describeTestOutcome(test: StandaloneTest, outcome: StandaloneTestOutcome, projectRoot: string, gateway: SessionGateway = 'mcp'): string {
  const { steps, failure, expectedFailure } = outcome;
  const error = outcome.error ?? expectedFailure?.error;
  const title = test.pair.test.titlePath.join(' › ');
  const status = expectedFailure?.error === undefined ? STATUS_TEXT[outcome.status] : 'failed as expected';
  const lines = [`Test "${title}" (${testLocation(test.pair.test)}) ${status} after ${formatTime(outcome.durationMs)}; ${plural(steps.length, 'step')} ran.`];
  if (expectedFailure !== undefined) lines.push(`Expected to fail: ${expectedFailure.reason}`);
  if (error !== undefined) {
    const phase = error.phase === undefined || error.phase === 'body' ? '' : ` in ${error.phase}`;
    lines.push(`${error.code}${phase}: ${error.message}`);
    const source = error.source ?? steps.findLast((step) => step.status !== 'passed')?.source;
    if (source !== undefined) {
      lines.push(`At ${source.file}:${source.line}:${source.column}`);
      const frame = codeFrame({ file: path.resolve(projectRoot, source.file), line: source.line, column: source.column }, plain, FRAME_CHARS);
      for (const row of frame) lines.push(`  ${row}`);
    }
  }
  if (outcome.skipReason !== undefined) lines.push(`Reason: ${outcome.skipReason}`);
  if (failure?.url !== undefined) lines.push(`URL at failure: ${failure.url}`);
  if (failure?.candidates !== undefined && failure.candidates.length > 0) {
    lines.push('On screen, closest to what the locator asked for:', ...failure.candidates.map((candidate) => `  ${candidate}`));
  }
  for (const secondary of outcome.secondaryErrors) {
    lines.push(`Also failed${secondary.phase === undefined || secondary.phase === 'body' ? '' : ` in ${secondary.phase}`}: ${secondary.code}: ${secondary.message}`);
  }
  if ((outcome.status !== 'passed' || error !== undefined) && steps.length > 0) {
    const shown = steps.slice(-MAX_STEPS);
    lines.push(shown.length < steps.length ? `Steps, the last ${shown.length} of ${steps.length}:` : 'Steps:');
    const nesting = nestingMarks(steps);
    for (const step of shown) lines.push(`  ${stepLine(step, nesting(step))}`);
  }
  lines.push(nextSteps(test, outcome, gateway));
  return lines.join('\n');
}

function stepLine(step: StepRecord, nesting: string): string {
  const hook = step.phase === undefined ? '' : ` in ${step.phase}`;
  const failed = step.status === 'passed' ? '' : ` ${step.error?.code ?? step.status}`;
  const at = step.source === undefined ? '' : ` (${step.source.file}:${step.source.line})`;
  return `${step.index + 1}. ${STEP_GLYPH[step.status]} ${nesting}${step.api}${step.label === '' ? '' : ` ${step.label}`}${hook}${failed}${at}`;
}

function nextSteps(test: StandaloneTest, outcome: StandaloneTestOutcome, gateway: SessionGateway): string {
  const hints = sessionHints(gateway);
  const teardown = `Its afterEach hooks and fixture teardown run at ${hints.closeName}.`;
  if (outcome.status === 'passed' || outcome.status === 'skipped') {
    return `The session is on the screen the test ended on. ${teardown}`;
  }
  const alone = test.file.tests.filter((each) => each.kind === 'test').length === 1;
  const rerun = alone ? test.pair.test.file : testLocation(test.pair.test);
  return `The session is on the screen where the test stopped: observe and locate from here, and act out the test's next lines to check them too, then fix the test file. ${teardown} To run the fixed test from the start, ${hints.rerunTest(rerun)}.`;
}
