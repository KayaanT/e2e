import type { ModelInstance } from '@e2e-dev/core/lib/types';
import { createScriptedInstance, scriptedResult, type ScriptedWarning } from './scripted-model.ts';

export interface LoopCall {
  readonly turn: number;
  readonly toolNames: readonly string[];
  readonly prompt: string;
  readonly imageParts: number;
  readonly lastPrompt: string;
  readonly userMessages: number;
  readonly toolResults: readonly string[];
  readonly lastToolResult: string;
  readonly system: string;
  readonly toolChoice: string;
  readonly providerOptions?: Record<string, unknown> | undefined;
  readonly toolCallOptions: readonly unknown[];
  readonly reasoningParts: number;
  readonly assistantText: readonly string[];
}

export interface LoopToolCall {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly providerMetadata?: Record<string, Record<string, unknown>>;
}

export type LoopResponder = (
  call: LoopCall,
) =>
  | readonly LoopToolCall[]
  | { readonly text: string; readonly reasoning?: string; readonly warnings?: readonly ScriptedWarning[] }
  | { readonly toolCalls: readonly LoopToolCall[]; readonly text?: string; readonly reasoning?: string; readonly warnings?: readonly ScriptedWarning[] };

export const loopCalls: LoopCall[] = [];

interface RawPart {
  readonly type: string;
  readonly text?: string;
  readonly providerOptions?: unknown;
  readonly output?: { readonly type: string; readonly value?: unknown };
}

interface RawMessage {
  readonly role: string;
  readonly content: string | readonly RawPart[];
}

interface RawOptions {
  readonly prompt: readonly RawMessage[];
  readonly tools?: readonly { readonly name: string }[];
  readonly toolChoice?: { readonly type: string; readonly toolName?: string };
  readonly providerOptions?: Record<string, unknown>;
}

export function installFakeLoopModel(respond: LoopResponder): ModelInstance {
  loopCalls.length = 0;
  let turn = 0;
  let callCounter = 0;
  return createScriptedInstance('fake-loop', 'scripted-loop', async (options: RawOptions) => {
    turn += 1;
    const toolResults = collectToolResults(options.prompt);
    const call: LoopCall = {
      turn,
      toolNames: (options.tools ?? []).map((tool) => tool.name).toSorted(),
      prompt: firstUserText(options.prompt),
      imageParts: countImages(options.prompt),
      lastPrompt: lastUserText(options.prompt),
      userMessages: options.prompt.filter((message) => message.role === 'user').length,
      toolResults,
      lastToolResult: toolResults[toolResults.length - 1] ?? '',
      system: options.prompt
        .filter((message) => message.role === 'system')
        .map(userText)
        .join('\n'),
      toolChoice: options.toolChoice?.type === 'tool' ? `tool:${options.toolChoice.toolName ?? ''}` : options.toolChoice?.type ?? 'auto',
      ...(options.providerOptions === undefined ? {} : { providerOptions: options.providerOptions }),
      toolCallOptions: options.prompt.flatMap((message) =>
        message.role === 'assistant' && typeof message.content !== 'string'
          ? message.content.filter((part) => part.type === 'tool-call').map((part) => part.providerOptions)
          : [],
      ),
      reasoningParts: options.prompt.reduce(
        (count, message) =>
          count +
          (message.role === 'assistant' && typeof message.content !== 'string'
            ? message.content.filter((part) => part.type === 'reasoning').length
            : 0),
        0,
      ),
      assistantText: options.prompt.flatMap((message) => {
        if (message.role !== 'assistant') return [];
        if (typeof message.content === 'string') return [message.content];
        return message.content.flatMap((part) => ((part.type === 'text' || part.type === 'reasoning') && part.text !== undefined ? [part.text] : []));
      }),
    };
    loopCalls.push(call);
    const answer = respond(call);
    const toPart = (toolCall: LoopToolCall) => ({
      type: 'tool-call' as const,
      toolCallId: `scripted_${(callCounter += 1)}`,
      toolName: toolCall.toolName,
      input: JSON.stringify(toolCall.input),
      ...(toolCall.providerMetadata === undefined ? {} : { providerMetadata: toolCall.providerMetadata }),
    });
    if (Array.isArray(answer)) {
      return scriptedResult(answer.map(toPart), 'tool-calls');
    }
    const object = answer as
      | { readonly text: string; readonly reasoning?: string; readonly warnings?: readonly ScriptedWarning[] }
      | { readonly toolCalls: readonly LoopToolCall[]; readonly text?: string; readonly reasoning?: string; readonly warnings?: readonly ScriptedWarning[] };
    const reasoning =
      object.reasoning === undefined ? [] : [{ type: 'reasoning' as const, text: object.reasoning }];
    if ('toolCalls' in object) {
      const prose = object.text === undefined ? [] : [{ type: 'text' as const, text: object.text }];
      return scriptedResult([...reasoning, ...prose, ...object.toolCalls.map(toPart)], 'tool-calls', object.warnings);
    }
    return scriptedResult([...reasoning, { type: 'text' as const, text: object.text }], 'stop', object.warnings);
  });
}

function firstUserText(prompt: readonly RawMessage[]): string {
  const first = prompt.find((message) => message.role === 'user');
  return first === undefined ? '' : userText(first);
}

function lastUserText(prompt: readonly RawMessage[]): string {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index]!;
    if (message.role === 'user') return userText(message);
  }
  return '';
}

function userText(message: RawMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content
    .filter((part) => part.type === 'text' && part.text !== undefined)
    .map((part) => part.text)
    .join('\n');
}

function collectToolResults(prompt: readonly RawMessage[]): string[] {
  const results: string[] = [];
  for (const message of prompt) {
    if (message.role !== 'tool' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'tool-result') continue;
      const output = part.output;
      if (output === undefined) continue;
      if (typeof output.value === 'string') {
        results.push(output.value);
      } else if (output.value !== undefined) {
        results.push(JSON.stringify(output.value));
      }
    }
  }
  return results;
}

export function nodeIdFor(observedText: string, pattern: RegExp): string {
  for (const line of observedText.replaceAll('\\n', '\n').replaceAll('\\"', '"').split('\n')) {
    if (!pattern.test(line)) continue;
    const id = /#(\S+)/.exec(line)?.[1];
    if (id !== undefined) return id;
  }
  throw new Error(`no observed node matching ${String(pattern)} in:\n${observedText}`);
}

export function imagePointFor(resultText: string, css: { readonly x: number; readonly y: number }): { x: number; y: number } {
  const scale = Number(/\((\d+(?:\.\d+)?) per CSS pixel\)/.exec(resultText)?.[1] ?? '1');
  return { x: Math.round(css.x * scale), y: Math.round(css.y * scale) };
}

function countImages(messages: readonly RawMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (message.role === 'user' && (part.type === 'image' || part.type === 'file')) count += 1;
      if (message.role !== 'tool' || part.type !== 'tool-result' || part.output?.type !== 'content') continue;
      if (!Array.isArray(part.output.value)) continue;
      count += part.output.value.filter((item: unknown) => {
        if (typeof item !== 'object' || item === null || !('type' in item)) return false;
        return item.type === 'image-data' || item.type === 'file-data' || item.type === 'image' || item.type === 'file';
      }).length;
    }
  }
  return count;
}
