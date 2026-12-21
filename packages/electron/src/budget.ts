import { CallBudget, withTimeout, type EngineCall } from '@e2e-dev/core/engine';
import { translate } from './errors.ts';

export class Budget extends CallBudget {
  constructor(operation: EngineCall, label: string) {
    super(operation, label, translate);
  }

  async sendUnlessRefused<T>(input: () => Promise<T>, refused: (answer: T) => boolean): Promise<T> {
    const before = this.sent;
    const answer = await this.send(input);
    if (refused(answer) && !before) this.withdraw();
    return answer;
  }
}

export function withBudget<T>(operation: EngineCall, label: string, work: (budget: Budget) => Promise<T>): Promise<T> {
  const budget = new Budget(operation, label);
  return budget.run(() => work(budget));
}

export function answerWithin<T>(pending: Promise<T>, ms: number): Promise<T | undefined> {
  return withTimeout(pending, Math.max(1, ms), () => new Error('no answer in time')).catch(() => undefined);
}
