import { addLabel, ensureLabel, issueLabels, pullRequestFiles, removeLabel } from '../github/client.ts';
import { triggeringPullRequest } from '../workflow-run/pull-request.ts';
import { SIZE_LABELS, sizeDescription, sizeOf, type ChangedFile } from './size.ts';

const dryRun = process.argv.includes('--dry-run');
const pr = await triggeringPullRequest();
if (pr === undefined) process.exit(0);
const { number } = pr;

const size = sizeOf(await pullRequestFiles<ChangedFile>(number));
console.log(`#${number}: ${size.counted} counted of ${size.total} changed lines -> ${size.label?.name ?? 'none'}`);
if (dryRun) process.exit(0);

const current = await issueLabels(number);
for (const name of current) {
  if (name !== size.label?.name && SIZE_LABELS.some((label) => label.name === name)) {
    await removeLabel(number, name);
  }
}
if (size.label !== undefined && !current.includes(size.label.name)) {
  const { name, color } = size.label;
  await ensureLabel({ name, color, description: sizeDescription(size.label) });
  await addLabel(number, name);
}
