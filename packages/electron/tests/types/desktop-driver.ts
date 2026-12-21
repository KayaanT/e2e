import type * as native from '../../../desktop/src/native.ts';
import type { DesktopDriver } from '../../src/desktop-driver.ts';

declare const driver: typeof native;
driver satisfies DesktopDriver;
