import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mobileNames, mobileProblems, unreadableMobileNames, unreadableWebSlugs, webProblems, webSlugs } from './benchmark-coverage.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const MOBILE_WITHOUT_AGENT = ['Control Inventory', 'Tap After Scroll'];

const webDir = join(ROOT, 'apps', 'web-benchmark');
const mobileDir = join(ROOT, 'apps', 'mobile-benchmark');

const webSource = readFileSync(join(webDir, 'app', 'src', 'examples.ts'), 'utf8');
const testFiles = new Set(readdirSync(join(webDir, 'tests')).filter((file) => file.endsWith('.e2e.ts')));

const mobileSource = readFileSync(join(mobileDir, 'src', 'examples.ts'), 'utf8');
const scenariosSource = readFileSync(join(mobileDir, 'tests-agent', 'scenarios.e2e.ts'), 'utf8');

const slugs = webSlugs(webSource);
const names = mobileNames(mobileSource);

if (slugs.length === 0 || names.length === 0) {
  const empty = [slugs.length === 0 ? 'web' : undefined, names.length === 0 ? 'mobile' : undefined].filter(Boolean).join(' and ');
  process.stderr.write(`benchmark coverage: the ${empty} catalog parses to no scenarios; nothing was checked\n`);
  process.exitCode = 1;
} else {
  const problems = [
    ...unreadableWebSlugs(webSource),
    ...unreadableMobileNames(mobileSource),
    ...webProblems({ slugs, testFiles }),
    ...mobileProblems({ names, scenariosSource, withoutAgent: MOBILE_WITHOUT_AGENT }),
  ];
  if (problems.length > 0) {
    process.stderr.write(`${problems.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`benchmark coverage: ${slugs.length} web scenarios and ${names.length} mobile scenarios have their tests\n`);
  }
}
