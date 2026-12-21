import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigurationError, TestError, validateJsonValue, type EngineDoctorCheck, type JsonValue } from '@e2e-dev/core/engine';
import { KEEP_NAMES_HELPER, pageFunctionSource } from './evaluation.ts';
import { describe, message } from './support.ts';

/**
 * One init script: a string of JavaScript source, a `{ path }` to a file of
 * it relative to the project root, or a function serialized into the page,
 * which can close over nothing from the test process.
 */
export type WebInitScript = string | { readonly path: string } | (() => unknown);

export function validateInitScripts(scripts: unknown): void {
  if (!Array.isArray(scripts)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ initScripts }) must be an array of scripts');
  }
  for (let index = 0; index < scripts.length; index += 1) {
    assertInitScript(scripts[index], (problem) => new ConfigurationError('INVALID_CONFIG', `web({ initScripts })[${index}] ${problem}`));
  }
}

export class ConfiguredInitScripts {
  private sources: readonly string[] = [];

  constructor(private readonly scripts: readonly WebInitScript[]) {}

  async load(projectRoot: string): Promise<void> {
    if (this.scripts.length === 0) return;
    this.sources = await Promise.all(this.scripts.map(async (script, index) => {
      try {
        return await initScriptSource(script, undefined, (file) => path.resolve(projectRoot, file));
      } catch (cause) {
        throw new ConfigurationError('INVALID_CONFIG', `web({ initScripts })[${index}] ${message(cause)}`, { cause });
      }
    }));
  }

  async doctor(projectRoot: string): Promise<EngineDoctorCheck[]> {
    if (this.scripts.length === 0) return [];
    try {
      await this.load(projectRoot);
    } catch (cause) {
      return [{ id: 'init-scripts', status: 'fail', message: message(cause) }];
    }
    return [{ id: 'init-scripts', status: 'pass', message: `${String(this.scripts.length)} ${this.scripts.length === 1 ? 'script reads' : 'scripts read'}` }];
  }

  forAttempt(): string[] {
    return [...this.sources];
  }
}

export async function testInitScriptSource(
  script: unknown,
  argument: { readonly arg: unknown } | undefined,
  resolvePath: (file: string) => string,
): Promise<string> {
  assertInitScript(script, (problem) => new TestError('INVALID_ARGUMENT', `context.addInitScript script ${problem}`));
  if (argument !== undefined && typeof script !== 'function') {
    throw new TestError('INVALID_ARGUMENT', 'context.addInitScript takes an argument only with a function script');
  }
  validateJsonValue(argument?.arg, 'addInitScript argument');
  try {
    return await initScriptSource(script, argument?.arg as JsonValue | undefined, resolvePath);
  } catch (cause) {
    throw new TestError('INVALID_ARGUMENT', `context.addInitScript ${message(cause)}`, { cause });
  }
}

export function initScriptLabel(script: unknown): string {
  if (typeof script === 'object' && script !== null && 'path' in script) return String(script.path);
  return typeof script === 'function' ? 'function' : 'source';
}

function assertInitScript(script: unknown, fail: (problem: string) => Error): asserts script is WebInitScript {
  if (typeof script === 'string' || typeof script === 'function') return;
  if (typeof script !== 'object' || script === null || Array.isArray(script)) {
    const got = typeof script === 'object' ? describe(script) : typeof script;
    throw fail(`must be a string of source, a { path }, or a function, got ${got}`);
  }
  const unknown = Object.keys(script).filter((key) => key !== 'path');
  if (unknown.length > 0) throw fail(`takes only path, got ${unknown.join(', ')}`);
  if (!('path' in script) || typeof script.path !== 'string' || script.path === '') throw fail('path must be a non-empty string');
}

async function initScriptSource(
  script: WebInitScript,
  arg: JsonValue | undefined,
  resolvePath: (file: string) => string,
): Promise<string> {
  if (typeof script === 'string') return script;
  if (typeof script === 'function') {
    return `(() => {\n${KEEP_NAMES_HELPER}\n(${pageFunctionSource(script)}\n)(${arg === undefined ? '' : `JSON.parse(${JSON.stringify(JSON.stringify(arg))})`});\n})();`;
  }
  const file = resolvePath(script.path);
  try {
    return `${await readFile(file, 'utf8')}\n//# sourceURL=${file.replace(/[\r\n]/g, '')}`;
  } catch (cause) {
    throw new Error(`path cannot be read: ${file} (${(cause as NodeJS.ErrnoException).code ?? message(cause)})`, { cause });
  }
}
