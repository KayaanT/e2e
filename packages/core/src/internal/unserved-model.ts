const UNSERVED_MODEL = Symbol.for('e2e.unserved-model.v1');

export function markUnservedModel<Failure extends Error>(failure: Failure, explanation: string): Failure {
  Object.defineProperty(failure, UNSERVED_MODEL, { value: explanation });
  return failure;
}

export function unservedModelExplanation(failure: unknown): string | undefined {
  const attempt = lastAttempt(failure);
  if (!(attempt instanceof Error)) return undefined;
  const explanation: unknown = Reflect.get(attempt, UNSERVED_MODEL);
  return typeof explanation === 'string' ? explanation : undefined;
}

function lastAttempt(failure: unknown): unknown {
  if (!(failure instanceof Error) || failure.name !== 'AI_RetryError') return failure;
  const chain = failure as { reason?: unknown; lastError?: unknown };
  return chain.reason !== 'abort' && chain.lastError !== undefined ? chain.lastError : failure;
}
