import { CollectionError } from '@e2e-dev/core/lib/internal/errors';
import { projectRelativePath, type SourceLocation } from '@e2e-dev/core/lib/internal/source';

export class FixtureUseError extends CollectionError {
  constructor(
    message: string,
    readonly declaredAt: SourceLocation | undefined,
  ) {
    super(message);
    this.name = 'FixtureUseError';
  }
}

export function declarationSite(cause: unknown, projectRoot: string, file: string): string {
  const site = (cause as { declaredAt?: Partial<SourceLocation> } | null)?.declaredAt;
  if (typeof site?.file !== 'string' || typeof site.line !== 'number') return file;
  const relative = projectRelativePath(projectRoot, site.file);
  return relative === undefined ? file : `${relative}:${site.line}`;
}
