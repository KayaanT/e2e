/** The electron engine's intake: `Runtime.evaluate` carries its reader into a window of the Electron it pins. */

import { DevTools, startWithReaderScripts, type PageRead, type PageReadOptions } from '../../../packages/electron/src/devtools.ts';
import { readWindow } from '../../../packages/electron/src/locate.ts';
import type { PageTarget } from '../../../packages/electron/src/page.ts';
import ensureElectron from '../../../packages/electron/tests/integration/electron-binary.ts';
import { openTestWindow } from '../../../packages/electron/tests/integration/test-window.ts';
import { TEST_ID_ATTRIBUTE, VIEWPORT, type Intake, type RawNode } from './intake.ts';

/** The engine's own protocol calls, with each read's raw answer kept as it passes. */
class ListenedDevTools extends DevTools {
  documents: RawNode[][] = [];

  override async read(page: PageTarget, options: PageReadOptions, selectors: readonly string[]): Promise<PageRead> {
    const answer = await super.read(page, options, selectors);
    this.documents.push(answer.nodes as unknown as RawNode[]);
    return answer;
  }
}

export const electronIntake: Intake = {
  name: 'electron',
  async open() {
    await ensureElectron();
    // A window lays out at its display's scale, which moves every box by half pixels from one host to the next.
    const opened = await openTestWindow(['--force-device-scale-factor=1']);
    const { page } = opened;
    const { session } = page;
    const devtools = new ListenedDevTools();
    const window = { page, serial: 1 };
    try {
      // As the engine follows a window (`AppProcess.follow`), and the size every intake reads at.
      startWithReaderScripts(session);
      await session.send('Emulation.setDeviceMetricsOverride', { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 1, mobile: false });
    } catch (cause) {
      await opened.close();
      throw cause;
    }
    return {
      async read(url) {
        const loaded = new Promise<void>((resolve) => {
          const off = session.on('Page.loadEventFired', () => {
            off();
            resolve();
          });
        });
        await session.send('Page.navigate', { url });
        await loaded;
        page.documentChanged();
        devtools.documents = [];
        const read = await readWindow(devtools, window, 'tree', { testIdAttribute: TEST_ID_ATTRIBUTE, open: [window] });
        return { documents: devtools.documents, tree: read.root };
      },
      close: () => opened.close(),
    };
  },
};
