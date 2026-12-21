import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function declaration(relative: string): string {
  return readFileSync(new URL(`../../dist/${relative}`, import.meta.url), 'utf8');
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`, 'u').test(text);
}

describe('the built declarations', () => {
  it('export nothing outside the runner consumed from e2e', () => {
    const index = declaration('index.d.ts');
    expect(mentions(index, 'renderMarkdownReport')).toBe(true);
    expect(mentions(index, 'foldLastRun')).toBe(true);
    for (const name of ['BLOCKABLE_CODES', 'RUNTIME_CODES', 'buildTraceEntry', 'readTraceEntry']) {
      expect(mentions(index, name), name).toBe(false);
    }
  });

  it('export nothing outside the runner consumed from e2e/agent', () => {
    expect(declaration('agent/public.d.ts')).toMatch(/export \* from '@e2e-dev\/core\/lib\/agent\/public';/u);
    const agent = readFileSync(new URL(import.meta.resolve('@e2e-dev/core/lib/agent/public').replace(/\.js$/u, '.d.ts')), 'utf8');
    expect(mentions(agent, 'defineTool')).toBe(true);
    for (const name of ['isDefinedTool', 'toolAppliesTo', 'createAgent', 'CreateAgentOptions', 'DefaultAgent']) {
      expect(mentions(agent, name), name).toBe(false);
    }
  });

  it('declares suite execution, exploration, and selection from e2e/runner and not from e2e', async () => {
    const runner = declaration('runner.d.ts');
    for (const name of ['list', 'run', 'RunOptions', 'RunResult', 'explore', 'ExploreOptions', 'ExploreResult', 'RunEventSink', 'ConfigurationError', 'isE2EError']) {
      expect(mentions(runner, name), name).toBe(true);
    }
    const api = await import(new URL('../../dist/runner.js', import.meta.url).href);
    expect(api.run).toBeTypeOf('function');
    expect(api.explore).toBeTypeOf('function');
    expect(declaration('index.d.ts')).not.toMatch(/export \{[^}]*\brun\b[^}]*\}/u);
    expect(declaration('index.d.ts')).not.toMatch(/export \{[^}]*\bexplore\b[^}]*\}/u);
    expect(mentions(declaration('index.d.ts'), 'list')).toBe(false);
    const sdk = await import(new URL('../../dist/index.js', import.meta.url).href);
    expect(sdk).not.toHaveProperty('run');
    expect(sdk).not.toHaveProperty('explore');
    expect(sdk).not.toHaveProperty('list');
  });

  it('declares the built-in reporter factories and their options from e2e/reporters', async () => {
    const reporters = declaration('reporters.d.ts');
    for (const name of ['list', 'dot', 'line', 'json', 'junit', 'markdown', 'ctrf', 'ListReporterOptions', 'DotReporterOptions', 'LineReporterOptions', 'JunitReporterOptions', 'MarkdownReporterOptions', 'CtrfReporterOptions']) {
      expect(mentions(reporters, name), name).toBe(true);
    }
    for (const name of ['ListReporter', 'runView', 'builtinReporter', 'builtin']) {
      expect(mentions(reporters, name), name).toBe(false);
    }
    const api = await import(new URL('../../dist/reporters.js', import.meta.url).href);
    expect(Object.keys(api).toSorted()).toEqual(['ctrf', 'dot', 'json', 'junit', 'line', 'list', 'markdown']);
  });

  it.each([
    ['oauth/chatgpt.d.ts', 'chatgpt', 'ChatGptOptions'],
    ['oauth/copilot.d.ts', 'copilot', 'CopilotOptions'],
    ['oauth/opencode-console.d.ts', 'opencodeConsole', 'OpencodeConsoleOptions'],
    ['oauth/grok.d.ts', 'grok', 'GrokOptions'],
  ])('%s declares a constructor of the model id alone', (file, constructor, options) => {
    const text = declaration(file);
    expect(text).toMatch(new RegExp(`export declare function ${constructor}\\(modelId: string\\): LanguageModelV4;`, 'u'));
    expect(mentions(text, options), options).toBe(false);
    expect(mentions(text, 'CredentialStore')).toBe(false);
  });
});
