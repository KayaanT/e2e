#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [url, ...rest] = process.argv.slice(2);
const match = url?.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
if (!match) {
  console.error('usage: init.mjs https://github.com/<owner>/<repo>/pull/<n> [--clone <path>]');
  process.exit(2);
}
const [, owner, repo, number] = match;
const slug = `${owner}/${repo}`;
const cloneFlag = rest.indexOf('--clone');
if (cloneFlag >= 0 && (rest[cloneFlag + 1] === undefined || rest[cloneFlag + 1].startsWith('--'))) {
  console.error('--clone needs the path of a local clone');
  process.exit(2);
}

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
const git = (cwd, ...args) => run('git', ['-C', cwd, ...args]).trim();
const attempt = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

const here = attempt(() => git(process.cwd(), 'rev-parse', '--show-toplevel'));
const dir = join(here ?? process.cwd(), '.pr-walkthrough', `${owner}-${repo}-${number}`);
mkdirSync(join(dir, 'logs'), { recursive: true });
if (here) {
  const exclude = git(here, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
  mkdirSync(dirname(exclude), { recursive: true });
  const ignored = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!/^\.pr-walkthrough\/$/m.test(ignored)) appendFileSync(exclude, `${ignored.endsWith('\n') || !ignored ? '' : '\n'}.pr-walkthrough/\n`);
}

const pr = JSON.parse(
  run('gh', [
    'pr', 'view', number, '-R', slug, '--json',
    'number,title,body,author,state,isDraft,additions,deletions,changedFiles,baseRefName,headRefName,headRefOid,commits,reviews,comments,statusCheckRollup,closingIssuesReferences,labels,url',
  ]),
);
writeFileSync(join(dir, 'pr.json'), JSON.stringify(pr, null, 2));

const threads = run('gh', [
  'api', `repos/${slug}/pulls/${number}/comments`, '--paginate',
  '--jq', '.[] | {user: .user.login, path, line, body, in_reply_to_id}',
]);
writeFileSync(join(dir, 'review-comments.jsonl'), threads);

function currentClone() {
  if (!here) return null;
  const name = attempt(() => run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {
    cwd: here, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim());
  return name?.toLowerCase() === slug.toLowerCase() ? here : null;
}

const localClone = cloneFlag >= 0 ? rest[cloneFlag + 1] : currentClone();
const headRef = `refs/pr-walkthrough/${number}/head`;
const baseRef = `refs/pr-walkthrough/${number}/base`;
const refspecs = [`+pull/${number}/head:${headRef}`, `+refs/heads/${pr.baseRefName}:${baseRef}`];
const spare = `/tmp/pr-walkthrough-${owner}-${repo}-${number}`;

function prepareCheckout() {
  if (localClone) {
    git(localClone, 'fetch', '--quiet', 'origin', ...refspecs);
    const atHead = git(localClone, 'rev-parse', 'HEAD') === git(localClone, 'rev-parse', headRef);
    if (atHead && git(localClone, 'status', '--porcelain') === '') return localClone;
    if (!existsSync(spare)) {
      git(localClone, 'worktree', 'add', '--quiet', '--detach', spare, headRef);
      return spare;
    }
  } else if (!existsSync(spare)) {
    run('gh', ['repo', 'clone', slug, spare, '--', '--filter=blob:none', '--quiet']);
  }
  git(spare, 'fetch', '--quiet', 'origin', ...refspecs);
  git(spare, 'checkout', '--quiet', '--detach', headRef);
  return spare;
}

const checkout = prepareCheckout();
const head = git(checkout, 'rev-parse', headRef);
const base = git(checkout, 'merge-base', headRef, baseRef);
writeFileSync(
  join(dir, 'meta.json'),
  JSON.stringify({ owner, repo, number: Number(number), head, base, checkout, localClone }, null, 2),
);
writeFileSync(join(dir, 'files.txt'), git(checkout, 'diff', '--stat=200', '--stat-count=500', base, head));
writeFileSync(join(dir, 'full.diff'), run('git', ['-C', checkout, 'diff', base, head]));

const checks = (pr.statusCheckRollup ?? []).reduce((acc, c) => {
  const state = c.conclusion || c.state || c.status || 'UNKNOWN';
  acc[state] = (acc[state] ?? 0) + 1;
  return acc;
}, {});
const quote = (path) => `'${path.replaceAll("'", "'\\''")}'`;
const targets = checkout === spare ? [spare, dir] : [dir];
const prune = checkout === spare && localClone ? ` && git -C ${quote(localClone)} worktree prune` : '';
const cleanup = `rm -rf ${targets.map(quote).join(' ')}${prune}`;

console.log(`dir       ${dir}`);
console.log(`checkout  ${checkout}${checkout === spare ? '' : '  (this worktree, already at the PR head)'}`);
console.log(`head      ${head}${head === pr.headRefOid ? '' : `  (GitHub reports ${pr.headRefOid})`}`);
console.log(`base      ${base}  (merge base with ${pr.baseRefName})`);
console.log(`size      +${pr.additions} -${pr.deletions} in ${pr.changedFiles} files, ${pr.commits.length} commits`);
console.log(`checks    ${JSON.stringify(checks)}`);
console.log(`read      pr.json, review-comments.jsonl, files.txt, full.diff`);
console.log(`cleanup   ${cleanup}`);
