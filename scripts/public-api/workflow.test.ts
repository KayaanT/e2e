import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../../.github/workflows/spec.yml', import.meta.url), 'utf8');

function stepThat(operation: RegExp): string {
  const found = workflow.split(/\n(?= {6}- )/u).filter((step) => operation.test(step));
  assert.equal(found.length, 1, `one step should match ${operation}`);
  return found[0]!;
}

void test('public-api steps of spec.yml stay non-blocking, guarded, and retained', () => {
  const detect = stepThat(/^ +run: node scripts\/public-api\/detect\.ts /mu);
  const upload = stepThat(/^ +name: public-api$/mu);
  for (const [what, step] of [
    ['the step that runs the detector', detect],
    ['the step that uploads its result', upload],
  ] as const) {
    assert.match(step, /^ {8}continue-on-error: true(?: +#.*)?$/mu, `${what} needs continue-on-error: true`);
  }
  assert.match(detect, /^ {8}id: public-api$/mu, 'detector step needs id: public-api');
  assert.match(
    upload,
    /steps\.public-api\.outcome == 'success'/u,
    'upload step should only run after a successful detection',
  );
  const retention = /^ {10}retention-days: (\d+)$/mu.exec(upload);
  assert.ok(retention !== null && Number(retention[1]) >= 7, 'public-api artifact retention-days should be at least 7');
});
