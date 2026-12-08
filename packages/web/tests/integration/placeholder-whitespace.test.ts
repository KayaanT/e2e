/**
 * A string placeholder query compares after whitespace normalization, as core
 * resolves it for every other engine: runs of whitespace are one space and the
 * ends are trimmed, on the attribute and on the query. Exact stays whole and
 * case-sensitive, substring stays case-insensitive, and a RegExp is passed
 * through as before. The fixture is `/placeholders`.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineCleanupContext, EngineHandle, LocatorExpression, OperationContext, TextPattern } from '@e2e-dev/core/engine';
import { web } from '../../src/index.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { ignoreTrace, noSecrets } from '../helpers/secrets.ts';

/** A cleanup budget long enough for the browser to close. */
function cleanup(): EngineCleanupContext {
  return { signal: new AbortController().signal, timeoutMs: 30_000 };
}

/** An operation of the one attempt this file runs. */
function operation(attemptId: string): OperationContext {
  return { signal: new AbortController().signal, timeoutMs: 30_000, runId: 'run-placeholders', attemptId, origin: 'test' };
}

/** A placeholder query for `value`. */
function byPlaceholder(value: TextPattern): LocatorExpression {
  return { kind: 'query', query: { kind: 'placeholder', value } };
}

const exact = (value: string): TextPattern => ({ kind: 'string', value, exact: true });
const substring = (value: string): TextPattern => ({ kind: 'string', value, exact: false });

/** Initializes the engine for the fixture app. */
async function boot(engine: EngineHandle, app: FixtureApp): Promise<void> {
  await engine.init!({
    runId: 'run-placeholders',
    targetName: 'web',
    projectRoot: process.cwd(),
    app: { site: new URL(app.url).hostname },
    env: {},
    headed: false,
    workerSlot: 0,
    log: () => undefined,
    signal: new AbortController().signal,
  });
}

describe('a string placeholder query', () => {
  let app: FixtureApp;
  let artifactsDir: string;
  const engine = web();
  const op = operation('placeholders-1');
  const testIds = (value: TextPattern) => engine.locate!(byPlaceholder(value), op).then((nodes) => nodes.map((node) => node.testId));

  beforeAll(async () => {
    app = await startFixtureApp();
    artifactsDir = mkdtempSync(path.join(tmpdir(), 'e2e-placeholders-'));
    await boot(engine, app);
    await engine.startAttempt!({ attemptId: 'placeholders-1', artifactsDir, signal: new AbortController().signal, resolveSecret: noSecrets, ...ignoreTrace });
    await engine.session!.open!(`${app.url}/placeholders`, op);
  });

  afterAll(async () => {
    await engine.endAttempt!(cleanup());
    await engine.dispose!(cleanup());
    await app.close();
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  it('matches exactly after normalizing whitespace on both sides', async () => {
    expect(await testIds(exact('Search products'))).toEqual(['doubled']);
    expect(await testIds(exact('Search  products'))).toEqual(['doubled']);
    expect(await testIds(exact('search \t products'))).toEqual(['lower']);
    expect(await testIds(exact('Email'))).toEqual(['trailing']);
    expect(await testIds(exact('  Email\t'))).toEqual(['trailing']);
    expect(await testIds(exact('Line one Line two'))).toEqual(['broken']);
  });

  it('keeps an exact match whole, case-sensitive, and literal', async () => {
    expect(await testIds(exact('Search'))).toEqual(['search']);
    expect(await testIds(exact('search products'))).toEqual(['lower']);
    expect(await testIds(exact('Search product'))).toEqual([]);
    expect(await testIds(exact('Say "hi" >> now'))).toEqual(['quoted']);
    expect(await testIds(exact('a/b (c) [d]*'))).toEqual(['special']);
    expect(await testIds(exact('a/b (c) [d]'))).toEqual([]);
    expect(await testIds(exact('a\\\\"b \'c\\\\\' d\\\\`'))).toEqual(['backslashes']);
    expect(await testIds(exact('a\\"b \'c\\\' d\\`'))).toEqual(['one-backslash']);
    expect(await testIds(exact('Example: {"name":""}'))).toEqual(['adjacent-double']);
    expect(await testIds(exact("e.g. 5' 10''"))).toEqual(['adjacent-single']);
    expect(await testIds(exact(''))).toEqual(['empty', 'spaces']);
    expect(await testIds(exact('   '))).toEqual(['empty', 'spaces']);
    expect(await testIds(exact('Search\u00a0products'))).toEqual(['doubled']);
  });

  it('matches a case-insensitive substring after normalizing whitespace', async () => {
    expect(await testIds(substring('search products'))).toEqual(['doubled', 'lower']);
    expect(await testIds(substring(' SEARCH '))).toEqual(['doubled', 'lower', 'search']);
    expect(await testIds(substring('one line'))).toEqual(['broken']);
    expect(await testIds(substring('"hi" >>'))).toEqual(['quoted']);
    expect(await testIds(substring('""'))).toEqual(['adjacent-double']);
    expect(await testIds(substring("10''"))).toEqual(['adjacent-single']);
    expect(await testIds(substring('straße'))).toEqual(['sharp-s']);
    expect(await testIds(substring('scale k'))).toEqual(['kelvin']);
    expect(await testIds(substring('𐐨'))).toEqual(['deseret']);
    expect(await testIds(substring('\\\\"'))).toEqual(['backslashes']);
  });

  it('still matches a RegExp', async () => {
    expect(await testIds({ kind: 'regexp', source: 'products$', flags: 'i' })).toEqual(['doubled', 'lower']);
    expect(await testIds({ kind: 'regexp', source: '"hi" >>', flags: 'u' })).toEqual(['quoted']);
  });
});
