import { parseChangesetFile } from '@changesets/parse';

export type Changeset = ReturnType<typeof parseChangesetFile>;

export const BREAKING = '**Breaking:**';
export const RELEASE = '**Release:**';

export function disallowedBumps(changeset: Changeset, versions: ReadonlyMap<string, string>): { name: string; type: 'minor' | 'major' }[] {
  if (changeset.summary.startsWith(RELEASE)) return [];
  const breaking = changeset.summary.startsWith(BREAKING);
  return changeset.releases.flatMap(({ name, type }) =>
    ((type === 'minor' && !breaking) || type === 'major') && versions.get(name)?.startsWith('0.') === true ? [{ name, type }] : [],
  );
}
