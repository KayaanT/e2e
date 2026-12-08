/**
 * Golden observations: every fixture page read through each engine's intake.
 *
 * - `goldens/<page>.json` is the reference intake's semantics of a page, the
 *   raw nodes its reader answered and the tree its projection built. A run
 *   fails on any change to them.
 * - `expected/<intake>.txt` lists how another intake's semantics differ from
 *   the reference's, one difference per line with the reason it is there. A
 *   run fails on a difference the file does not list and on a listed one
 *   that no longer happens.
 * - `boxes/<platform>/<intake>.json` is every box an intake read, compared
 *   only on the platform it was written on (see `src/normalize.ts`).
 *
 * `E2E_DOM_GOLDENS_UPDATE=1` rewrites all three from the run; a new line of
 * an expected file is marked `TODO` and fails until someone writes its
 * reason. `E2E_DOM_INTAKES=web,bidi-chromium` runs only the intakes named,
 * and the reference always.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diffExpectations, readExpectations, TODO_REASON, writeExpectations } from '../../../packages/web/tests/crosscheck/expectations.ts';
import { compare, type Difference } from '../src/compare.ts';
import { PAGES } from '../src/fixtures.ts';
import type { IntakeSession, Observation } from '../src/intake.ts';
import { INTAKES } from '../src/intakes.ts';
import { normalize, serialize, serializePages, type Normalized } from '../src/normalize.ts';
import { serveFixtures, type FixtureServer } from '../src/server.ts';

const ROOT = path.join(import.meta.dirname, '..');
const UPDATE = process.env['E2E_DOM_GOLDENS_UPDATE'] === '1';
const SELECTED = process.env['E2E_DOM_INTAKES']?.split(',');
const REFERENCE = INTAKES[0];
const unknownIntakes = SELECTED?.filter((name) => !INTAKES.some((intake) => intake.name === name)) ?? [];
// A misspelt name would run the reference alone and pass having compared nothing.
if (unknownIntakes.length > 0) throw new Error(`E2E_DOM_INTAKES names no intake: ${unknownIntakes.join(', ')}. The intakes are ${INTAKES.map((intake) => intake.name).join(', ')}.`);
const HINT = 'rerun with E2E_DOM_GOLDENS_UPDATE=1 and review the diff';

const slug = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/^-|-$/g, '');
const goldenFile = (page: string): string => path.join(ROOT, 'goldens', `${slug(page)}.json`);
const boxesFile = (intake: string): string => path.join(ROOT, 'boxes', process.platform, `${intake}.json`);
const expectedFile = (intake: string): string => path.join(ROOT, 'expected', `${intake}.txt`);

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** One difference as a line of an expected file, without its reason. */
function keyOf(page: string, intake: string, difference: Difference, count: number): string {
  return [
    page,
    `${difference.scope} ${difference.field}`,
    count === 1 ? difference.node : `${difference.node} (${count} nodes)`,
    `under ${difference.under}`,
    `${REFERENCE.name} ${difference.reference}`,
    `${intake} ${difference.other}`,
  ].join(' | ').replaceAll('\n', ' ');
}

let server: FixtureServer;
/** What the reference read, by page, for the intakes after it. */
const reference = new Map<string, Normalized>();

beforeAll(async () => {
  server = await serveFixtures(PAGES);
});

afterAll(async () => {
  await server?.close();
});

it('keeps a golden file for a fixture page only', () => {
  const files = existsSync(path.join(ROOT, 'goldens')) ? readdirSync(path.join(ROOT, 'goldens')) : [];
  const wanted = new Set(PAGES.map((page) => `${slug(page.name)}.json`));
  expect(files.filter((file) => !wanted.has(file)), 'delete the golden files of pages the fixtures no longer hold').toEqual([]);
});

for (const intake of INTAKES) {
  // The reference always runs: every other intake is compared with what it read in this run.
  describe.skipIf(intake !== REFERENCE && SELECTED !== undefined && !SELECTED.includes(intake.name))(intake.name, () => {
    let session: IntakeSession;
    const read = new Map<string, Normalized>();
    const seen = new Set<string>();
    const pages = new Set<string>();

    beforeAll(async () => {
      session = await intake.open(server.origin);
    });

    afterAll(async () => {
      await session?.close();
    });

    for (const [index, page] of PAGES.entries()) {
      it(page.name, async () => {
        const observe = async (): Promise<Observation> => {
          const observation = await session.read(server.urlOf(index));
          // Each intake listens for the engine's read at a private seam; a renamed call would otherwise look like a reader that answers nothing.
          if (observation.documents.length === 0) throw new Error(`the ${intake.name} intake saw no document of the read: it no longer listens where the engine reads`);
          return observation;
        };
        const first = normalize(await observe(), server.origin);
        const again = normalize(await observe(), server.origin);
        expect(again, 'the page read differently the second time it loaded').toEqual(first);
        read.set(page.name, first);
        if (intake === REFERENCE) {
          reference.set(page.name, first);
          const text = serialize(first.semantics);
          if (UPDATE) write(goldenFile(page.name), text);
          else expect(text, `${HINT} of goldens/${slug(page.name)}.json`).toBe(existsSync(goldenFile(page.name)) ? readFileSync(goldenFile(page.name), 'utf8') : '');
          return;
        }
        const counts = new Map<string, number>();
        const golden = reference.get(page.name);
        if (golden === undefined) throw new Error(`${REFERENCE.name} has no read of this page to compare with: its own test of the page failed or did not run`);
        const differences = compare(golden.semantics, first.semantics);
        const sameNode = (difference: Difference): string => keyOf(page.name, intake.name, difference, 1);
        for (const difference of differences) counts.set(sameNode(difference), (counts.get(sameNode(difference)) ?? 0) + 1);
        for (const difference of differences) seen.add(keyOf(page.name, intake.name, difference, counts.get(sameNode(difference))!));
        pages.add(page.name);
      });
    }

    it.skipIf(intake === REFERENCE)(`differs from ${REFERENCE.name} only as expected/${intake.name}.txt lists`, () => {
      const file = expectedFile(intake.name);
      const header = [
        `# How ${intake.name} reads the fixture pages differently from ${REFERENCE.name}, one difference per line:`,
        `# page | raw or tree, and the field | role "name" | under its parent | ${REFERENCE.name} <value> | ${intake.name} <value> | reason`,
        '# Generated by E2E_DOM_GOLDENS_UPDATE=1; edit only the reasons. See tests/goldens.test.ts.',
      ].join('\n');
      const expected = existsSync(file) ? readExpectations(file) : new Map<string, string>();
      // A page taken out of the fixtures never runs, so its lines would never go stale.
      const orphaned = [...expected.keys()].filter((key) => !PAGES.some((page) => key.startsWith(`${page.name} | `)));
      if (UPDATE) {
        mkdirSync(path.dirname(file), { recursive: true });
        writeExpectations(file, header, new Map([...expected].filter(([key]) => !orphaned.includes(key))), seen, pages);
        return;
      }
      const { unexpected, stale } = diffExpectations(expected, seen, pages);
      const todo = [...expected].filter(([, reason]) => reason === TODO_REASON).map(([key]) => key);
      expect({ unexpected, stale, orphaned, todo }, `${HINT} of expected/${intake.name}.txt`).toEqual({ unexpected: [], stale: [], orphaned: [], todo: [] });
    });

    it(`reads the boxes of boxes/${process.platform}/${intake.name}.json`, (context) => {
      const text = serializePages(new Map([...read].map(([page, normalized]) => [page, normalized.boxes])));
      const file = boxesFile(intake.name);
      if (UPDATE) write(file, text);
      // Boxes follow the host's fonts: a platform nobody recorded has none to compare with.
      else if (!existsSync(file)) context.skip();
      else expect(text, `${HINT} of boxes/${process.platform}/${intake.name}.json`).toBe(readFileSync(file, 'utf8'));
    });
  });
}
