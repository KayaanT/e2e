const builtExploreModule = '../../dist/explore/index.js';
export const { explore: builtExplore } = (await import(builtExploreModule)) as typeof import('../../src/explore/index.ts');
