import { ConfigurationError, rejectUnknownKeys } from '@e2e-dev/core/engine';

/** The desktop operating system the engine drives, as its platform label. */
export type DesktopPlatform = 'macos' | 'windows';

/**
 * Options of the desktop engine. Every optional value also accepts
 * `undefined`, so values read straight from `process.env` need no
 * conditional spread.
 */
export interface DesktopOptions {
  /**
   * What an observation captures. `full` (default) includes static text, so
   * judgments can read labels; `interactive` keeps only the controls and
   * the nodes that hold them. Locators read the whole window either way.
   */
  readonly snapshot?: 'full' | 'interactive' | undefined;
  /**
   * Allows physical input: the real pointer and keyboard, which take focus
   * and move the cursor. Off by default: every action goes through the
   * accessibility API or into the app's own event queue, which leaves the
   * user's pointer and focus alone, and the app stays in the background. On,
   * `app.open()` brings the app forward, which some apps need before they
   * show a window, keys and typing go through the real keyboard, and the
   * engine also offers `doubleTap`, `hover`, and point-addressed taps.
   */
  readonly physicalInput?: boolean | undefined;
  /**
   * How long the engine waits after an action the agent took before the agent
   * observes again, in milliseconds; `false` skips the wait. A test's own
   * steps never wait: `expect` polls their outcome. Default 150.
   */
  readonly settle?: number | false | undefined;
  /**
   * How many levels of a window's accessibility tree a read goes down, from
   * 1 to 50. A read cut short at this depth cannot prove a control absent or
   * the only one, so a locator on such a window reads again until its
   * timeout: raise it for an app nested deeper. Default 24.
   */
  readonly maxDepth?: number | undefined;
  /**
   * `app.open()` attaches to the copy of the app the user already runs,
   * with the user's documents and accounts, and the end of the session
   * leaves it open. When no copy runs, the engine launches one as usual and
   * quits it at the end. macOS only. Off by default.
   */
  readonly attach?: boolean | undefined;
}

const OPTION_KEYS = Object.keys({ snapshot: true, physicalInput: true, settle: true, maxDepth: true, attach: true } satisfies Record<keyof DesktopOptions, true>);

export interface ResolvedDesktopOptions {
  readonly interactiveOnly: boolean;
  readonly physicalInput: boolean;
  readonly settleMs: number;
  readonly maxDepth: number;
  readonly attach: boolean;
}

const DEFAULT_SETTLE_MS = 150;

const DEFAULT_MAX_DEPTH = 24;

const MAX_DEPTH_LIMIT = 50;

export function resolveOptions(options: DesktopOptions | undefined): ResolvedDesktopOptions {
  const bag: DesktopOptions = options === undefined ? {} : options;
  if (typeof bag !== 'object' || bag === null) throw new ConfigurationError('INVALID_CONFIG', 'desktop() options must be an object');
  rejectUnknownKeys('desktop() options', bag, OPTION_KEYS);
  const { snapshot, physicalInput, settle, maxDepth, attach } = bag;
  if (snapshot !== undefined && snapshot !== 'full' && snapshot !== 'interactive') {
    throw new ConfigurationError('INVALID_CONFIG', `desktop({ snapshot }) must be 'full' or 'interactive', got ${JSON.stringify(snapshot)}`);
  }
  if (physicalInput !== undefined && typeof physicalInput !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', 'desktop({ physicalInput }) must be a boolean');
  }
  if (settle !== undefined && settle !== false && (!Number.isInteger(settle) || settle < 0)) {
    throw new ConfigurationError('INVALID_CONFIG', 'desktop({ settle }) must be a whole number of milliseconds, or false');
  }
  if (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_DEPTH_LIMIT)) {
    throw new ConfigurationError('INVALID_CONFIG', `desktop({ maxDepth }) must be a whole number from 1 to ${MAX_DEPTH_LIMIT}`);
  }
  if (attach !== undefined && typeof attach !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', 'desktop({ attach }) must be a boolean');
  }
  return {
    interactiveOnly: snapshot === 'interactive',
    physicalInput: physicalInput === true,
    settleMs: settle === false ? 0 : (settle ?? DEFAULT_SETTLE_MS),
    maxDepth: maxDepth ?? DEFAULT_MAX_DEPTH,
    attach: attach === true,
  };
}

export function hostPlatform(nodePlatform: NodeJS.Platform = process.platform): DesktopPlatform | undefined {
  if (nodePlatform === 'darwin') return 'macos';
  if (nodePlatform === 'win32') return 'windows';
  return undefined;
}

export function unsupportedPlatform(): string {
  return `desktop() is not supported on ${process.platform}: it drives macOS and Windows apps only`;
}

export function requireSupportedOS(): void {
  if (hostPlatform() === undefined) throw new ConfigurationError('UNSUPPORTED_CAPABILITY', unsupportedPlatform());
}
