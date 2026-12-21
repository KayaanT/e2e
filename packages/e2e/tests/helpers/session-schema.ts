import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const SCHEMA_ROOT = path.resolve(
  fileURLToPath(import.meta.url),
  '..', '..', '..',
  'schema',
);

let validator: ValidateFunction | undefined;

function compiled(): ValidateFunction {
  if (validator === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats.default(ajv);
    const schema = JSON.parse(
      readFileSync(path.join(SCHEMA_ROOT, 'session-v1.schema.json'), 'utf8'),
    ) as Record<string, unknown>;
    validator = ajv.compile(schema);
  }
  return validator;
}

function isValidSessionEnvelope(document: unknown): boolean {
  return compiled()(document) as boolean;
}

export function assertValidSessionEnvelope(document: unknown): void {
  if (!isValidSessionEnvelope(document)) {
    throw new Error(`session-1 schema violation:\n${JSON.stringify(compiled().errors, null, 2)}`);
  }
}

