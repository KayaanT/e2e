import { triggeringPullRequest } from '../workflow-run/pull-request.ts';
import { announceTakeover, labeledBy, livePullRequest, takeoverAnnouncement, withdrawTakeover } from './github.ts';
import { TAKEOVER_LABEL, isCommunity, payloadAuthor, takeoverChange } from './rules.ts';

const dryRun = process.argv.includes('--dry-run');
const pr = await triggeringPullRequest();
if (pr === undefined) process.exit(0);

const author = payloadAuthor(pr);
if (pr.state !== 'open' || !isCommunity(author)) {
  console.log(`#${pr.number}: not an open community PR, skipping`);
  process.exit(0);
}

const { labels } = await livePullRequest(pr.number);
const existing = await takeoverAnnouncement(pr.number);
const change = takeoverChange({
  labels,
  author: author.login,
  maintainer: await labeledBy(pr.number, TAKEOVER_LABEL),
  announced: existing?.body,
});

if (change === undefined) {
  console.log(`#${pr.number}: the takeover announcement matches the label`);
} else if (change === 'withdraw') {
  console.log(`#${pr.number}: takeover withdrawn${dryRun ? ' (dry run)' : ''}`);
  if (!dryRun && existing !== undefined) await withdrawTakeover(existing);
} else {
  console.log(`#${pr.number}: ${change.maintainer} takes over from ${author.login}${dryRun ? ' (dry run)' : ''}\n${change.announce}`);
  if (!dryRun) await announceTakeover(pr.number, change.maintainer, change.announce, existing);
}
