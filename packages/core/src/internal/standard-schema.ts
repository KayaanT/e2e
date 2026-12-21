import type { StandardSchemaV1 } from '../types.ts';
import { TestError } from './errors.ts';

export function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
  const props = (schema as StandardSchemaV1 | undefined)?.['~standard'];
  return typeof props === 'object' && props !== null && props.version === 1 && typeof props.validate === 'function';
}

export function requireStandardSchema(schema: unknown, label: string): asserts schema is StandardSchemaV1 {
  if (!isStandardSchema(schema)) {
    throw new TestError('INVALID_ARGUMENT', `${label} must implement Standard Schema v1`);
  }
}

export function describeIssue(issue: StandardSchemaV1.Issue): string {
  const fieldPath = (issue.path ?? [])
    .map((segment) => (typeof segment === 'object' ? String(segment.key) : String(segment)))
    .join('.');
  return fieldPath === '' ? issue.message : `${fieldPath}: ${issue.message}`;
}
