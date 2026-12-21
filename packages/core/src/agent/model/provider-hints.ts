import { createHash } from 'node:crypto';
import type { ModelMessage, SystemModelMessage } from 'ai';
import type { ProviderOptions } from '../../types.ts';

export interface ProviderModelRef {
  readonly provider?: string | undefined;
  readonly modelId?: string | undefined;
}

export interface ProviderHints {
  instructions(system: string): string | SystemModelMessage;
  providerOptions(base: ProviderOptions | undefined, system: string): ProviderOptions | undefined;
  markLatest(messages: ModelMessage[]): ModelMessage[];
  afterEdit(messages: ModelMessage[], index: number): ModelMessage[];
}

const ANTHROPIC_BREAKPOINT = { cacheControl: { type: 'ephemeral' } } as const;

export function providerHints(model: ProviderModelRef | undefined): ProviderHints {
  const anthropic = speaksAnthropic(model);
  const openai = openaiOptionsKey(model);
  return {
    instructions: (system) =>
      anthropic ? { role: 'system', content: system, providerOptions: { anthropic: ANTHROPIC_BREAKPOINT } } : system,
    providerOptions: (base, system) =>
      openai === undefined
        ? base
        : { ...base, [openai]: { promptCacheKey: promptCacheKey(system), store: false, ...base?.[openai] } },
    markLatest: (messages) => (anthropic ? moveBreakpoint(messages) : messages),
    afterEdit: (messages, index) => (anthropic ? withoutReasoningFrom(messages, index) : messages),
  };
}

function speaksAnthropic(model: ProviderModelRef | undefined): boolean {
  if (idPrefix(model, 'anthropic/') || providerPrefix(model, 'anthropic')) return true;
  const provider = (model?.provider ?? '').toLowerCase();
  const id = (model?.modelId ?? '').toLowerCase();
  return provider.includes('.anthropic') || /(?:^|\.)anthropic\.claude/.test(id);
}

function openaiOptionsKey(model: ProviderModelRef | undefined): 'openai' | 'azure' | undefined {
  const provider = (model?.provider ?? '').toLowerCase();
  if (provider === 'gateway') return idPrefix(model, 'openai/') ? 'openai' : undefined;
  if (!provider.endsWith('.responses')) return undefined;
  if (provider.includes('azure')) return 'azure';
  return provider.startsWith('openai') ? 'openai' : undefined;
}

function idPrefix(model: ProviderModelRef | undefined, prefix: string): boolean {
  return (model?.modelId ?? '').toLowerCase().startsWith(prefix);
}

function providerPrefix(model: ProviderModelRef | undefined, prefix: string): boolean {
  return (model?.provider ?? '').toLowerCase().startsWith(prefix);
}

export function promptCacheKey(system: string): string {
  return `e2e-${createHash('sha256').update(system).digest('hex').slice(0, 16)}`;
}

function moveBreakpoint(messages: ModelMessage[]): ModelMessage[] {
  if (messages.length === 0) return messages;
  const last = messages.length - 1;
  return messages.map((message, index) => (index === last ? withBreakpoint(message) : withoutBreakpoint(message)));
}

function withBreakpoint(message: ModelMessage): ModelMessage {
  const anthropic = message.providerOptions?.['anthropic'];
  return {
    ...message,
    providerOptions: { ...message.providerOptions, anthropic: { ...anthropic, ...ANTHROPIC_BREAKPOINT } },
  };
}

function withoutBreakpoint(message: ModelMessage): ModelMessage {
  const anthropic = message.providerOptions?.['anthropic'];
  if (anthropic === undefined || !('cacheControl' in anthropic)) return message;
  const { cacheControl: _dropped, ...rest } = anthropic;
  const { anthropic: _anthropic, ...others } = message.providerOptions ?? {};
  const providerOptions = Object.keys(rest).length === 0 ? others : { ...others, anthropic: rest };
  if (Object.keys(providerOptions).length === 0) {
    const { providerOptions: _none, ...bare } = message;
    return bare;
  }
  return { ...message, providerOptions };
}

function withoutReasoningFrom(messages: ModelMessage[], index: number): ModelMessage[] {
  let changed = false;
  const next = messages.flatMap((message, position) => {
    if (position < index || message.role !== 'assistant' || typeof message.content === 'string') return [message];
    const content = message.content.filter((part) => part.type !== 'reasoning');
    if (content.length === message.content.length) return [message];
    changed = true;
    return content.length === 0 ? [] : [{ ...message, content }];
  });
  return changed ? next : messages;
}
