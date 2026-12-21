import { expect } from 'vitest';
import { resultByTitle, runProject } from './run-project.ts';

export async function runRequest(code: string) {
  const file = `import assert from 'node:assert/strict';
import { test } from 'e2e';

test('request', async ({ request }) => {
${code}
});
`;
  const { outcome, project } = await runProject({ 'tests/request.e2e.ts': file }, {});
  try {
    const result = resultByTitle(outcome, 'request');
    expect(result.status, JSON.stringify(result.attempts[0]?.error)).toBe('passed');
    return outcome.report;
  } finally {
    project.cleanup();
  }
}
