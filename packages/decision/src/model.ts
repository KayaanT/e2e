import { ConfigurationError } from 'e2e/engine';
export interface ModelNeeds {
  readonly caller: string;
  readonly questionType: 'choice' | 'boolean';
  readonly example: string;
}
export function checkModel(model: unknown, { caller, questionType, example }: ModelNeeds): void {
  if (typeof model === 'function') {
    throw new ConfigurationError('INVALID_CONFIG', `${caller}({ model }) got a function, not a model; call it with a model id, ${example}`);
  }
  if (typeof model !== 'object' || model === null) {
    const got = typeof model === 'string' ? `the string ${JSON.stringify(model)}` : String(model);
    throw new ConfigurationError('INVALID_CONFIG', `${caller}({ model }) got ${got}; ${example}`);
  }
  const fields = model as Record<string, unknown>;
  const name = `${String(fields['provider'])}/${String(fields['modelId'])}`;
  if (typeof fields['doDecide'] !== 'function' && typeof fields['doEvaluate'] !== 'function') {
    const kind = typeof fields['doGenerate'] === 'function' ? `the language model ${name}` : 'an object that is not a decision model';
    throw new ConfigurationError('INVALID_CONFIG', `${caller}({ model }) got ${kind}; ${example}`);
  }
  if (fields['specificationVersion'] !== 'v4') {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${caller}({ model }) got ${name}, a ${String(fields['specificationVersion'])} model; the AI SDK decides with v4 decision models`,
    );
  }
  const supported = fields['supportedQuestionTypes'];
  if (!Array.isArray(supported) || !supported.includes(questionType)) {
    throw new ConfigurationError('INVALID_CONFIG', `${caller}({ model }) got ${name}, which does not answer ${questionType} questions`);
  }
}
export function checkProviderOptions(value: unknown, caller: string): void {
  if (value === undefined || isOptionsRecord(value)) return;
  throw new ConfigurationError('INVALID_CONFIG', `${caller}({ providerOptions }) maps provider names to option objects, e.g. { gateway: { zeroDataRetention: true } }`);
}
function isOptionsRecord(value: unknown): boolean {
  const isRecord = (v: unknown): boolean => {
    if (typeof v !== 'object' || v === null) return false;
    const prototype: unknown = Object.getPrototypeOf(v);
    return prototype === Object.prototype || prototype === null;
  };
  return isRecord(value) && Object.values(value as object).every(isRecord);
}
