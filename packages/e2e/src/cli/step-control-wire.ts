import { z } from 'zod';
import { STEP_ACTIONS } from '../run/step-socket.ts';

export { ATTACH_PROTOCOL, AttachHello, AttachRequest, NO_HELD_TEST } from '../run/step-attachment-wire.ts';

export const StepRequest = z.object({ action: z.enum(STEP_ACTIONS), log: z.string().optional() });
export const StepReply = z.object({ text: z.string(), exitCode: z.number() });
