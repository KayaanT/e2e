import type { JSONSchema7 } from 'ai';
import type { StandardSchemaV1 } from '../../types.ts';
import { loadAiSdk } from '../ai-sdk.ts';

export async function deriveJsonSchema(
  schema: StandardSchemaV1,
): Promise<JSONSchema7 | undefined> {
  try {
    const { asSchema } = await loadAiSdk();
    const projected = await asSchema(schema as never).jsonSchema;
    return isUsable(projected) ? shapeOf(projected) : undefined;
  } catch {
    return undefined;
  }
}

function isUsable(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return false;
  const record = schema as Record<string, unknown>;
  return (
    record['type'] !== undefined ||
    record['properties'] !== undefined ||
    record['anyOf'] !== undefined ||
    record['oneOf'] !== undefined ||
    record['$ref'] !== undefined
  );
}

const SHAPE_KEYWORDS = new Set(['type', 'enum', 'const', 'required', 'nullable', 'description', '$ref']);
const SUBSCHEMA_KEYWORDS = new Set(['items', 'additionalProperties']);
const SUBSCHEMA_LIST_KEYWORDS = new Set(['anyOf', 'oneOf', 'allOf', 'prefixItems', 'items']);
const SUBSCHEMA_MAP_KEYWORDS = new Set(['properties', 'definitions', '$defs']);

function shapeOf(schema: JSONSchema7): JSONSchema7 {
  const shape: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(schema)) {
    if (SHAPE_KEYWORDS.has(keyword)) {
      shape[keyword] = value;
    } else if (SUBSCHEMA_LIST_KEYWORDS.has(keyword) && Array.isArray(value)) {
      const members = (value as JSONSchema7[]).map(shapeOf);
      const kept = keyword === 'allOf' ? members.filter((member) => !refinesOnly(member, schema.type)) : members;
      if (kept.length > 0) shape[keyword] = kept;
    } else if (SUBSCHEMA_KEYWORDS.has(keyword)) {
      shape[keyword] = isSchemaObject(value) ? shapeOf(value) : value;
    } else if (SUBSCHEMA_MAP_KEYWORDS.has(keyword) && isSchemaObject(value)) {
      shape[keyword] = Object.fromEntries(
        Object.entries(value).map(([name, member]) => [name, isSchemaObject(member) ? shapeOf(member) : member]),
      );
    }
  }
  return shape;
}

function refinesOnly(member: JSONSchema7, type: JSONSchema7['type']): boolean {
  const keys = Object.keys(member);
  return keys.length === 0 || (keys.length === 1 && JSON.stringify(member.type) === JSON.stringify(type));
}

function isSchemaObject(value: unknown): value is JSONSchema7 {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
