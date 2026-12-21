import type { JSONSchema7 } from 'ai';
import { z } from 'zod';

export const ToolContractSchema = z.object({
  name: z.string(),
  description: z.string(),
  signature: z.string(),
  readOnly: z.boolean(),
  project: z.boolean(),
  inputSchema: z.custom<JSONSchema7>((value) => typeof value === 'object' && value !== null && !Array.isArray(value)),
});

export type ToolContract = Readonly<z.infer<typeof ToolContractSchema>>;
