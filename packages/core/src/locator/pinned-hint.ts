import { FIRST_SCREEN } from '../engine/contract.ts';
import { diagnosticCall, type EngineCall, type TargetSession } from '../engine/surface.ts';

const MAX_QUOTED_TITLE = 80;

export async function pinnedScreenHint(windows: TargetSession['windows'], screen: string | undefined, operation: () => EngineCall): Promise<string> {
  if (screen !== FIRST_SCREEN || !windows.addressable) return '';
  let title: string;
  try {
    const { screens, activeId, primaryId } = await windows.list(diagnosticCall(operation()));
    if (activeId === primaryId) return '';
    const active = screens.find((each) => each.id === activeId);
    if (active === undefined) return '';
    ({ title } = active);
  } catch {
    return '';
  }
  if (title === '' || title.length > MAX_QUOTED_TITLE) {
    return 'screen stays on the first screen, and another is active: take it with context.waitForScreen() or context.screens()';
  }
  const literal = /['\\\n\r]/.test(title) ? JSON.stringify(title) : `'${title}'`;
  return `screen stays on the first screen, and ${JSON.stringify(title)} is active: take it with context.waitForScreen() or context.screens({ title: ${literal} })`;
}
