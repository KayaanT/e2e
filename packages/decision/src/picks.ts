import { AgentError } from 'e2e';
import type { Decision } from './decide.ts';
import { NONE } from './questions.ts';
export interface Gates {
  readonly minProbability: number;
  readonly minConfidence: number;
}
export type Chosen<T> = { readonly key: string; readonly value: T; readonly answer?: Decision } | { readonly blocked: string };
export function pick<T>(answer: Decision | undefined, offered: ReadonlyMap<string, T>, gates: Gates, what: string, operation: string): Chosen<T> {
  if (answer === undefined) {
    const [lone] = offered;
    if (offered.size === 1 && lone !== undefined) return { key: lone[0], value: lone[1] };
    throw invalid(`The decision model returned no ${what} answer.`);
  }
  if (answer.choice === NONE) return { blocked: `The decision model chose ${operation} but no ${what} for it (${describe(answer)}).` };
  if (answer.choice === undefined) throw invalid(`The decision model chose an unavailable ${what}.`);
  const value = offered.get(answer.choice);
  if (value === undefined) throw invalid(`The decision model chose an unavailable ${what}.`);
  if (!gated(answer, gates)) return { blocked: `The ${what} is uncertain (${describe(answer)}).` };
  return { key: answer.choice, value, answer };
}
export type Verdict = 'holds' | 'fails' | 'inconclusive';
const VERDICTS: ReadonlySet<string> = new Set<Verdict>(['holds', 'fails', 'inconclusive']);
export function verdictOf(answer: Decision | undefined, gates: Gates): Verdict | 'below gate' {
  const verdict = need(answer, 'verdict');
  if (verdict.choice === undefined || !VERDICTS.has(verdict.choice)) throw invalid('The decision model chose an unavailable verdict.');
  return gated(verdict, gates) ? (verdict.choice as Verdict) : 'below gate';
}
export function invalid(message: string): AgentError {
  return new AgentError('MODEL_OUTPUT_INVALID', message);
}
export function need(answer: Decision | undefined, what: string): Decision {
  if (answer === undefined) throw invalid(`The decision model returned no ${what} answer.`);
  return answer;
}
export function gated(decision: Decision, gates: Gates): boolean {
  return decision.probability >= gates.minProbability && decision.confidence >= gates.minConfidence;
}
export function describe(decision: Decision): string {
  return `p=${decision.probability.toFixed(3)}, confidence ${decision.confidence.toFixed(3)}`;
}
