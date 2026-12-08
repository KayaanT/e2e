/**
 * Every intake the suite reads the pages through. The first is the reference:
 * its semantics are the golden files, and every other intake is listed by how
 * it differs from them. A new engine is one more entry.
 */

import { bidiIntake } from './bidi-intake.ts';
import { electronIntake } from './electron-intake.ts';
import type { Intake } from './intake.ts';
import { playwrightChromiumExecutable, webIntake } from './web-intake.ts';

// Mozilla ships Windows Firefox as an installer only, so the engine has no build of it to install there.
const firefox = process.platform === 'win32' ? [] : [bidiIntake('firefox')];

export const INTAKES: readonly [Intake, ...Intake[]] = [webIntake, bidiIntake('chromium', playwrightChromiumExecutable), ...firefox, electronIntake];
