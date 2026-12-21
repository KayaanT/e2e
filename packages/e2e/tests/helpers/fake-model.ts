import type { ModelInstance } from '@e2e-dev/core/lib/types';
import { createScriptedInstance, scriptedResult } from './scripted-model.ts';

function enforceRequestSchema(answer: unknown, schema: unknown): unknown {
  if (
    typeof answer !== 'object' ||
    answer === null ||
    Array.isArray(answer) ||
    typeof schema !== 'object' ||
    schema === null
  ) {
    return answer;
  }
  const shape = schema as { properties?: Record<string, unknown>; additionalProperties?: unknown };
  if (shape.additionalProperties !== false || shape.properties === undefined) return answer;
  const declared = new Set(Object.keys(shape.properties));
  return Object.fromEntries(
    Object.entries(answer as Record<string, unknown>).filter(([key]) => declared.has(key)),
  );
}

export interface FakeCall {
  readonly modelId: string;
  readonly schemaName: string;
  readonly schema: unknown;
  readonly system: string;
  readonly prompt: string;
  readonly instruction: string;
  readonly observation: string;
  readonly revision: string;
  readonly lines: readonly string[];
  readonly images: readonly FakeImage[];
  readonly settings: FakeSettings;
}

export interface FakeSettings {
  readonly maxOutputTokens: number | undefined;
  readonly temperature: number | undefined;
  readonly providerOptions: unknown;
}

export interface FakeImage {
  readonly mediaType: string | undefined;
  readonly bytes: number;
}

export type FakeResponder = (call: FakeCall) => unknown;

export const fakeCalls: FakeCall[] = [];

type FakePart = {
  readonly type: string;
  readonly text?: string;
  readonly data?: unknown;
  readonly mediaType?: string;
};

type FakePrompt = readonly {
  readonly role: string;
  readonly content: string | readonly FakePart[];
}[];

export function installFakeModel(
  responder: FakeResponder,
  options: { modelId?: string; reasoning?: string } = {},
): ModelInstance {
  fakeCalls.length = 0;
  const modelId = options.modelId ?? 'scripted';
  return createScriptedInstance(
    'fake',
    modelId,
    async (request: {
      prompt: FakePrompt;
      responseFormat?: { type: string; name?: string; schema?: unknown } | undefined;
      maxOutputTokens?: number | undefined;
      temperature?: number | undefined;
      providerOptions?: unknown;
    }) => {
      const system = promptText(request.prompt, 'system');
      const prompt = promptText(request.prompt, 'user');
      const observation = section(prompt, 'observation');
      const parsed: FakeCall = {
        modelId,
        schemaName: request.responseFormat?.name ?? inferSchemaName(prompt),
        schema: request.responseFormat?.schema,
        system,
        prompt,
        instruction: section(prompt, 'instruction').trim(),
        observation,
        revision: promptRevision(prompt),
        lines: observation.split('\n').filter((line) => line.trim() !== ''),
        images: promptImages(request.prompt),
        settings: {
          maxOutputTokens: request.maxOutputTokens,
          temperature: request.temperature,
          providerOptions: request.providerOptions,
        },
      };
      fakeCalls.push(parsed);
      const raw = enforceRequestSchema(await responder(parsed), request.responseFormat?.schema);
      const reasoning =
        options.reasoning === undefined ? [] : [{ type: 'reasoning' as const, text: options.reasoning }];
      return scriptedResult([...reasoning, { type: 'text' as const, text: JSON.stringify(raw) }], 'stop');
    },
  );
}

function promptText(prompt: FakePrompt, role: string): string {
  const parts: string[] = [];
  for (const message of prompt) {
    if (message.role !== role) continue;
    if (typeof message.content === 'string') {
      parts.push(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'text' && part.text !== undefined) parts.push(part.text);
    }
  }
  return parts.join('\n');
}

function promptRevision(prompt: string): string {
  const tree = /<observation revision="([^"]+)"/.exec(prompt)?.[1];
  if (tree !== undefined) return tree;
  return /observation revision is "([^"]+)"/.exec(prompt)?.[1] ?? '';
}

function promptImages(prompt: FakePrompt): FakeImage[] {
  const images: FakeImage[] = [];
  for (const message of prompt) {
    if (message.role !== 'user' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'image' && part.type !== 'file') continue;
      images.push({ mediaType: part.mediaType, bytes: byteLength(part.data) });
    }
  }
  return images;
}

function byteLength(data: unknown): number {
  if (data instanceof Uint8Array) return data.byteLength;
  if (typeof data === 'string') return data.length;
  if (typeof data === 'object' && data !== null && 'data' in data) {
    return byteLength((data as { data: unknown }).data);
  }
  return 0;
}

function inferSchemaName(prompt: string): string {
  return /^(?:Test: [^\n]*\n\n)?Extract the requested data/u.test(prompt) ? 'agent-extract-2' : '';
}

function section(prompt: string, name: string): string {
  const pattern = new RegExp(`<${name}[^>]*>\\n([\\s\\S]*?)\\n</${name}>`);
  return pattern.exec(prompt)?.[1] ?? '';
}

export function judgment(result: boolean | 'inconclusive', explanation: string): unknown {
  const protocolVersion = 'agent-judgment-2';
  if (result === 'inconclusive') return { protocolVersion, verdict: result, explanation };
  return { protocolVersion, verdict: result ? 'holds' : 'fails', explanation };
}

export function extracted(value: unknown): unknown {
  return { found: true, value, missing: null };
}

export function notFound(missing: string): unknown {
  return { found: false, value: null, missing };
}
