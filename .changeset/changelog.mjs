import github from '@changesets/changelog-github';

const getReleaseLine = github.getReleaseLine;

const getDependencyReleaseLine = async (_changesets, dependenciesUpdated) => {
  if (dependenciesUpdated.length === 0) return '';
  return [
    '\n\n- Updated dependencies:',
    ...dependenciesUpdated.map((dependency) => `  - ${dependency.name}@${dependency.newVersion}`),
  ].join('\n');
};

export default { getReleaseLine, getDependencyReleaseLine };
