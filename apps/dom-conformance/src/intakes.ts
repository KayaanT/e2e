import { electronIntake } from './electron-intake.ts';
import type { Intake } from './intake.ts';
import { webIntake } from './web-intake.ts';

export const INTAKES: readonly [Intake, ...Intake[]] = [webIntake, electronIntake];
