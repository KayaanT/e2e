import { setTimeout as delay } from 'node:timers/promises';
import { graphql, removeLabel } from '../github/client.ts';
import { READY_LABEL, failingHeadChecks, staleReasons, type HeadRun, type HeadStatus, type LabeledPullRequest } from './stale.ts';

const MERGEABLE_ATTEMPTS = 6;
const MERGEABLE_WAIT_MS = 10_000;

const dryRun = process.argv.includes('--dry-run');

interface CheckSuiteNode {
  status: string;
  conclusion: string | null;
  workflowRun: { databaseId: number; workflow: { name: string } } | null;
}

interface RollupNode {
  context?: string;
  state?: string;
  databaseId?: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  checkSuite?: { workflowRun: { databaseId: number } | null };
}

interface Page {
  repository: {
    pullRequests: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: {
        number: number;
        mergeable: string;
        isDraft: boolean;
        labels: { nodes: { name: string }[] };
        latestOpinionatedReviews: { nodes: { state: string; author: { login: string } | null }[] };
        commits: {
          nodes: {
            commit: {
              checkSuites: { nodes: CheckSuiteNode[] };
              statusCheckRollup: { contexts: { nodes: RollupNode[] } } | null;
            };
          }[];
        };
      }[];
    };
  };
}

async function labeled(): Promise<LabeledPullRequest[]> {
  const all: LabeledPullRequest[] = [];
  let after: string | null = null;
  do {
    const { repository }: Page = await graphql<Page>(
      `query($owner: String!, $name: String!, $label: String!, $after: String) {
        repository(owner: $owner, name: $name) {
          pullRequests(states: OPEN, labels: [$label], first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              number mergeable isDraft
              labels(first: 100) { nodes { name } }
              latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state author { login } } }
              commits(last: 1) {
                nodes {
                  commit {
                    checkSuites(first: 100) {
                      nodes {
                        status conclusion
                        workflowRun { databaseId workflow { name } }
                      }
                    }
                    statusCheckRollup {
                      contexts(first: 100) {
                        nodes {
                          ... on StatusContext { context state }
                          ... on CheckRun { databaseId name status conclusion checkSuite { workflowRun { databaseId } } }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }`,
      { label: READY_LABEL, after },
    );
    const page: Page['repository']['pullRequests'] = repository.pullRequests;
    for (const node of page.nodes) {
      const commit = node.commits.nodes[0]?.commit;
      const runs: HeadRun[] = [];
      for (const suite of commit?.checkSuites.nodes ?? []) {
        if (suite.workflowRun !== null) {
          runs.push({
            workflow: suite.workflowRun.workflow.name,
            id: suite.workflowRun.databaseId,
            status: suite.status,
            conclusion: suite.conclusion,
          });
        }
      }
      const statuses: HeadStatus[] = [];
      for (const context of commit?.statusCheckRollup?.contexts.nodes ?? []) {
        if (context.context !== undefined && context.state !== undefined) {
          statuses.push({ name: context.context, state: context.state });
        } else if (context.name !== undefined && context.databaseId !== undefined && context.status !== undefined && context.checkSuite?.workflowRun === null) {
          runs.push({ workflow: context.name, id: context.databaseId, status: context.status, conclusion: context.conclusion ?? null });
        }
      }
      all.push({
        number: node.number,
        mergeable: node.mergeable,
        isDraft: node.isDraft,
        labels: node.labels.nodes.map(({ name }) => name),
        verdicts: node.latestOpinionatedReviews.nodes.map(({ state, author }) => ({ state, author: author?.login ?? null })),
        failedChecks: failingHeadChecks(runs, statuses),
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after !== null);
  return all;
}

async function settled(): Promise<LabeledPullRequest[]> {
  let prs = await labeled();
  for (let attempt = 1; attempt < MERGEABLE_ATTEMPTS && prs.some(({ mergeable }) => mergeable === 'UNKNOWN'); attempt++) {
    await delay(MERGEABLE_WAIT_MS);
    prs = await labeled();
  }
  return prs;
}

let removed = 0;
for (const pr of await settled()) {
  const reasons = staleReasons(pr);
  if (reasons.length === 0) {
    if (pr.mergeable === 'UNKNOWN') console.log(`#${pr.number}: mergeability still unknown, left for the next run`);
    continue;
  }
  removed++;
  console.log(`${dryRun ? 'would remove' : 'removing'} the label from #${pr.number}: ${reasons.join('; ')}`);
  if (dryRun) continue;
  await removeLabel(pr.number, READY_LABEL);
}
console.log(`${dryRun ? 'would remove' : 'removed'} the label from ${removed} PR(s)`);
