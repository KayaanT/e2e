import { graphql, setMarkerComment } from '../github/client.ts';
import { formatComment, MARKER, type ChangedFile, type Preview } from './comment.ts';

const { PR_NUMBER, PR_SHA: sha, PREVIEW_URL: url, REQUESTED_SHA: requested, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
const kind = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const number = Number(PR_NUMBER);

function usage(): never {
  process.stderr.write(
    'usage: post.ts <ready|failed|awaiting-approval|head-moved> [--dry-run], with PR_NUMBER and PR_SHA set, PREVIEW_URL for ready, and REQUESTED_SHA for head-moved\n',
  );
  process.exit(2);
}
if (!Number.isInteger(number) || !sha) usage();

type FilesPage = {
  repository: {
    pullRequest: {
      headRefOid: string;
      files: { nodes: ChangedFile[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
    };
  };
};

async function pullRequest(): Promise<{ head: string; files: ChangedFile[] }> {
  const files: ChangedFile[] = [];
  for (let after: string | null = null; ; ) {
    const page: FilesPage = await graphql<FilesPage>(
      'query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid files(first: 100, after: $after) { nodes { path changeType } pageInfo { hasNextPage endCursor } } } } }',
      { number, after },
    );
    const { headRefOid, files: batch } = page.repository.pullRequest;
    files.push(...batch.nodes);
    if (!batch.pageInfo.hasNextPage) return { head: headRefOid, files };
    after = batch.pageInfo.endCursor;
  }
}

const current = await pullRequest();

function describe(head: string): Preview {
  switch (kind) {
    case 'ready':
      return url ? { kind, url, sha: head, files: current.files } : usage();
    case 'failed':
      return { kind, sha: head, runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` };
    case 'awaiting-approval':
      return { kind, sha: head };
    case 'head-moved':
      return requested ? { kind, requested, sha: head } : usage();
    default:
      return usage();
  }
}
const preview = describe(sha);
const body = formatComment(preview);
if (dryRun) {
  console.log(body);
} else if (current.head !== sha) {
  console.log(`#${number}: the head moved past ${sha.slice(0, 7)} to ${current.head.slice(0, 7)}; posting nothing`);
} else {
  await setMarkerComment(number, MARKER, body);
  console.log(`#${number}: set the docs preview comment (${kind})`);
}
