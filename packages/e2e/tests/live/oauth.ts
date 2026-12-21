import { generateText, tool } from 'ai';
import { z } from 'zod';
import type { LanguageModelV4 } from '@ai-sdk/provider';

const [kind = 'copilot', modelId] = process.argv.slice(2);
const constructors: Record<string, (id: string) => Promise<LanguageModelV4>> = {
  copilot: async (id) => (await import('../../src/oauth/copilot.ts')).copilot(id),
  chatgpt: async (id) => (await import('../../src/oauth/chatgpt.ts')).chatgpt(id),
  grok: async (id) => (await import('../../src/oauth/grok.ts')).grok(id),
  'opencode-console': async (id) => (await import('../../src/oauth/opencode-console.ts')).opencodeConsole(id),
};
const defaults: Record<string, string> = { copilot: 'claude-sonnet-5', chatgpt: 'gpt-6-luna', grok: 'grok-4', 'opencode-console': 'deepseek-v4.1-flash' };
const construct = constructors[kind];
if (construct === undefined) throw new Error(`unknown kind ${kind}; one of ${Object.keys(constructors).join(', ')}`);
const model = await construct(modelId ?? defaults[kind]!);

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4ISeHFTEMLQkAkL9BAbKfPiIAAAAASUVORK5CYII=',
  'base64',
);
const started = Date.now();
const result = await generateText({
  model,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'What color is this square? Report it with the tool.' }, { type: 'file', data: png, mediaType: 'image/png' }] }],
  tools: { report: tool({ inputSchema: z.object({ color: z.string() }) }) },
  toolChoice: { type: 'tool', toolName: 'report' },
});
console.log(JSON.stringify({ provider: model.provider, model: model.modelId, ms: Date.now() - started, toolCalls: result.toolCalls.map((c) => ({ name: c.toolName, input: c.input })), usage: result.usage }, null, 2));
