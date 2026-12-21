import { readFileSync } from 'node:fs';
import { addLabel, removeLabel, setMarkerComment } from '../github/client.ts';
import { READY_MARKER, blockedComment, readyBlockers, readyRequest, type CommentPayload } from './gates.ts';
import { snapshot } from './snapshot.ts';
import { READY_LABEL, staleReasons } from './stale.ts';

const eventPath = process.env.GITHUB_EVENT_PATH;
if (!eventPath) {
  process.stderr.write('GITHUB_EVENT_PATH is required\n');
  process.exit(2);
}
const dryRun = process.argv.includes('--dry-run');
const number = readyRequest(JSON.parse(readFileSync(eventPath, 'utf8')) as CommentPayload);
if (number === undefined) {
  console.log('not a /ready comment from the author of an open PR; nothing to do');
  process.exit(0);
}

const pr = await snapshot(number);
if (pr.state !== 'OPEN') {
  console.log(`#${number} is no longer open; nothing to do`);
  process.exit(0);
}
const blockers = pr.moved ? ['a push landed while the PR was being checked; comment `/ready` again once its checks are green'] : readyBlockers(pr);
if (blockers.length > 0) {
  console.log(`#${number} is not ready:\n${blockers.map((blocker) => `- ${blocker}`).join('\n')}`);
  if (!dryRun) await setMarkerComment(number, READY_MARKER, blockedComment(blockers));
  process.exit(0);
}
console.log(`#${number} is ready at ${pr.head}${dryRun ? ' (dry run)' : ''}`);
if (dryRun) process.exit(0);
await addLabel(number, READY_LABEL);
await setMarkerComment(number, READY_MARKER, undefined);
const after = await snapshot(number);
if (after.head !== pr.head || staleReasons(after).length > 0) {
  console.log(`#${number} changed meanwhile; removing the label`);
  await removeLabel(number, READY_LABEL);
}
