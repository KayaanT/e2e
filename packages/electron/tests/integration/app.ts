import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { launch, type EngineOverridesOf, type LaunchOptions } from '@e2e-dev/core';
import { electron, type ElectronEngine } from '@e2e-dev/electron/engine';
import { electronBinary } from './electron-binary.ts';

type AppFolder = {
  readonly files?: Readonly<Record<string, string>>;
  readonly executable?: string;
};

export const SHOWN = process.platform !== 'darwin';

export const SHOWN_MS = 1000;

export const REFUSAL_WAIT = { timeout: 3_000 };

type PromptPart = { readonly type: string; readonly text?: string; readonly toolCallId?: string; readonly output?: unknown };

type ModelCall<Part extends { readonly type: string }> = {
  readonly prompt: readonly { readonly role: string; readonly content: string | readonly Part[] }[];
};

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

export async function launchApp(main: string, options: Omit<LaunchOptions<EngineOverridesOf<ElectronEngine>>, 'cwd'> = {}, folder: AppFolder = {}) {
  const directory = tempFolder();

  writeFileSync(path.join(directory, 'main.js'), `const { app, BrowserWindow } = require('electron');\n${main}\n`);
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'electron-test', main: 'main.js' }));

  for (const [name, content] of Object.entries(folder.files ?? {})) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), content);
  }

  if (folder.executable !== undefined) {
    writeFileSync(path.join(directory, 'executable'), folder.executable, { mode: 0o755 });
  }

  const executablePath = folder.executable === undefined ? electronBinary() : path.join(directory, 'executable');

  return await launch(electron({ executablePath }), { app: { appPath: '.' }, timeout: 20_000, ...options, cwd: directory });
}

export function tempFolder(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'e2e-electron-'));
  directories.push(directory);

  return directory;
}

export function oneWindow(html: string, { shown = false }: { readonly shown?: boolean } = {}): string {
  return `app.whenReady().then(() => new BrowserWindow({ show: ${shown} }).loadURL(${JSON.stringify(dataUrl(html))}));`;
}

export function noInspectorBinary({ ownFolder = false }: { readonly ownFolder?: boolean } = {}): string {
  return `#!/bin/sh\nshift\nexec "${electronBinary()}" ${ownFolder ? '"$(dirname "$0")" ' : ''}"$@"\n`;
}

export function toolCall(toolCallId: string, toolName: string, input: unknown) {
  return {
    content: [{ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) }],
    finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
    usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 }, totalTokens: 2 },
    warnings: [],
  };
}

export function scriptedModel<Part extends { readonly type: string } = PromptPart>(answer: (call: ModelCall<Part>) => ReturnType<typeof toolCall>) {
  return {
    specificationVersion: 'v4',
    provider: 'scripted',
    modelId: 'scripted',
    async doGenerate(call: ModelCall<Part>) {
      return answer(call);
    },
  };
}

export function dataUrl(html: string): string {
  return `data:text/html,${encodeURIComponent(html)}`;
}
