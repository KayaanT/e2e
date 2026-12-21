import { statSync } from 'node:fs';
import path from 'node:path';
import { MAX_TRACE_UPLOAD_PATHS } from '../cache/trace.ts';
import { TestError } from '../internal/errors.ts';
import { projectEntry } from '../internal/paths.ts';
import { AgentError } from './error.ts';
import { SAMPLE_NAMES, SAMPLE_PREFIX, samplePath } from './sample-files.ts';

interface UploadPolicyHost {
  recordPolicy(name: string, decision: 'allowed' | 'denied', code?: string): void;
}

export interface AuthorizedUpload {
  readonly given: readonly string[];
  readonly resolved: readonly string[];
}

export function authorizeUploadPaths(host: UploadPolicyHost, paths: unknown, projectRoot: string): AuthorizedUpload {
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')) {
    throw new TestError('INVALID_ARGUMENT', 'upload requires one or more non-empty project-relative file paths');
  }
  if (paths.length > MAX_TRACE_UPLOAD_PATHS) {
    throw new TestError('INVALID_ARGUMENT', `upload takes at most ${String(MAX_TRACE_UPLOAD_PATHS)} files at once`);
  }
  const deny = (reason: string): never => {
    host.recordPolicy('upload.path', 'denied', 'POLICY_DENIED');
    throw new AgentError('POLICY_DENIED', reason);
  };
  const resolved = paths.map((entry) => {
    if (entry.startsWith(SAMPLE_PREFIX)) return sample(entry.slice(SAMPLE_PREFIX.length));
    const absolute = path.resolve(projectRoot, entry);
    const found = projectEntry(projectRoot, absolute);
    if (found === 'outside') {
      return deny(`${JSON.stringify(entry)} is outside the project root; only files inside the project can be uploaded`);
    }
    if (found === 'unresolvable') {
      throw new TestError('INVALID_ARGUMENT', `${JSON.stringify(entry)} cannot be resolved under the project root (a symlink loop, an unreadable directory, or a malformed name)`);
    }
    if (found === 'hidden') {
      return deny(`${JSON.stringify(entry)} is a hidden file or sits under a hidden directory; those are never uploaded`);
    }
    let file;
    try {
      file = statSync(absolute);
    } catch {
      throw new TestError('INVALID_ARGUMENT', `no file at ${JSON.stringify(entry)} under the project root`);
    }
    if (!file.isFile()) throw new TestError('INVALID_ARGUMENT', `${JSON.stringify(entry)} is not a regular file`);
    return absolute;
  });
  host.recordPolicy('upload.path', 'allowed');
  return { given: paths, resolved };
}

function sample(name: string): string {
  const found = samplePath(name);
  if (found === undefined) {
    throw new TestError(
      'INVALID_ARGUMENT',
      `no sample file named ${JSON.stringify(name)}; the samples are ${SAMPLE_NAMES.map((known) => `${SAMPLE_PREFIX}${known}`).join(', ')}`,
    );
  }
  return found;
}
