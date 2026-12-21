import { describe, expect, it } from 'vitest';
import { projectRelativePath, sourceLocation } from '@e2e-dev/core/lib/internal/source';

function stackThrough(file: string): string {
  return ['Error: boom', `    at Object.<anonymous> (${file}:14:3)`, '    at run (/repo/app/node_modules/e2e/dist/run/steps.js:9:1)'].join('\n');
}

describe('sourceLocation', () => {
  it('keeps a frame under the root relative to it', () => {
    expect(sourceLocation(stackThrough('/repo/app/tests/a.e2e.ts'), '/repo/app')).toEqual({ file: 'tests/a.e2e.ts', line: 14, column: 3 });
  });

  it('names nothing for a sibling directory sharing the root prefix', () => {
    expect(sourceLocation(stackThrough('/repo/app-shared/helpers.ts'), '/repo/app')).toBeUndefined();
  });
});

describe('projectRelativePath', () => {
  it('names a file under the root relative to it, whether or not the root ends in a separator', () => {
    expect(projectRelativePath('/repo/app', '/repo/app/tests/a.e2e.ts')).toBe('tests/a.e2e.ts');
    expect(projectRelativePath('/repo/app/', '/repo/app/tests/a.e2e.ts')).toBe('tests/a.e2e.ts');
    expect(projectRelativePath('/', '/repo/app/tests/a.e2e.ts')).toBe('repo/app/tests/a.e2e.ts');
  });

  it('names nothing for the root itself', () => {
    expect(projectRelativePath('/repo/app', '/repo/app')).toBeUndefined();
    expect(projectRelativePath('/repo/app/', '/repo/app')).toBeUndefined();
  });

  it('names nothing for a file above the root or beside it', () => {
    expect(projectRelativePath('/repo/app', '/repo/helpers.ts')).toBeUndefined();
    expect(projectRelativePath('/repo/app', '/repo')).toBeUndefined();
    expect(projectRelativePath('/repo/app', '/repo/app-shared/helpers.ts')).toBeUndefined();
  });

});

it('rejects long slash-only stack frames', () => {
  expect(sourceLocation('    at ' + '/'.repeat(200_000), '/repo/app')).toBeUndefined();
});

it.each(['file:/repo/app/tests/a%20b.e2e.ts', 'file:///repo/app/tests/a%20b.e2e.ts', 'file://localhost/repo/app/tests/a%20b.e2e.ts'])('keeps a stack frame using %s', file => {
  expect(sourceLocation(stackThrough(file), '/repo/app')).toEqual({ file: 'tests/a b.e2e.ts', line: 14, column: 3 });
});
