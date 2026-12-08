import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { snapshot } from './snapshot.ts';

beforeEach(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  process.env.GITHUB_REPOSITORY = 'e2e-inc/e2e';
});
afterEach(() => mock.restoreAll());

interface PageOptions {
  head: string;
  threads?: string[];
  checks?: string[];
  more?: { threads?: string; checks?: string };
}

/** One GraphQL page of the PR: review threads by URL, checks by name, and the cursors that say more follow. */
const page = ({ head, threads = [], checks = [], more = {} }: PageOptions) => ({
  data: {
    repository: {
      pullRequest: {
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        headRefOid: head,
        author: { login: 'ada' },
        labels: { nodes: [{ name: 'size:S' }] },
        latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: null }] },
        reviewThreads: {
          pageInfo: { hasNextPage: more.threads !== undefined, endCursor: more.threads ?? null },
          nodes: threads.map((url) => ({ isResolved: false, resolvedBy: null, comments: { nodes: [{ url, author: { login: 'grace' } }] } })),
        },
        commits: {
          nodes: [
            {
              commit: {
                checkSuites: { nodes: [{ status: 'COMPLETED', conclusion: 'SUCCESS', workflowRun: { databaseId: 1 } }, { status: 'QUEUED', conclusion: null, workflowRun: null }] },
                statusCheckRollup: {
                  contexts: {
                    pageInfo: { hasNextPage: more.checks !== undefined, endCursor: more.checks ?? null },
                    nodes: checks.map((name) => (name.startsWith('status:') ? { context: name, state: 'SUCCESS' } : { name, status: 'COMPLETED', conclusion: 'SUCCESS' })),
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
});

/** Answers each GraphQL request with the next of `pages` and collects the variables sent. */
function stubGraphql(pages: unknown[]): Record<string, unknown>[] {
  const sent: Record<string, unknown>[] = [];
  mock.method(globalThis, 'fetch', async (_input: string | URL, init?: RequestInit) => {
    sent.push((JSON.parse(String(init?.body)) as { variables: Record<string, unknown> }).variables);
    return Response.json(pages[sent.length - 1]);
  });
  return sent;
}

test('merges every page of threads and checks, each list from its own cursor', async () => {
  const sent = stubGraphql([
    page({ head: 'h1', threads: ['t1'], checks: ['spec'], more: { threads: 'T1', checks: 'C1' } }),
    page({ head: 'h1', threads: ['t2'], checks: ['status:deploy'], more: { checks: 'C2' } }),
    page({ head: 'h1', checks: ['lint'] }),
  ]);
  const pr = await snapshot(7);
  assert.deepEqual(pr.threads.map(({ url }) => url), ['t1', 't2']);
  assert.deepEqual(pr.threads[0], { isResolved: false, resolvedBy: null, authors: ['grace'], url: 't1' });
  assert.deepEqual(pr.checks.map(({ name }) => name), ['spec', 'status:deploy', 'lint']);
  assert.deepEqual(sent.map(({ threads, checks }) => [threads, checks]), [[null, null], ['T1', 'C1'], ['T1', 'C2']]);
  assert.deepEqual(
    { head: pr.head, moved: pr.moved, author: pr.author, labels: pr.labels, verdicts: pr.verdicts, runs: pr.runs.length },
    { head: 'h1', moved: false, author: 'ada', labels: ['size:S'], verdicts: [{ state: 'APPROVED', author: null }], runs: 1 },
  );
});

test('stops and says so when a push lands between pages', async () => {
  const sent = stubGraphql([page({ head: 'h1', checks: ['spec'], more: { checks: 'C1' } }), page({ head: 'h2', checks: ['spec'], more: { checks: 'C2' } })]);
  const pr = await snapshot(7);
  assert.equal(pr.moved, true);
  assert.equal(pr.head, 'h2');
  assert.equal(sent.length, 2);
});
