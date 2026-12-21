import { spawn } from 'node:child_process';

export interface BrowserCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export function platformOpenCommand(platform: NodeJS.Platform, openable: string): BrowserCommand {
  if (platform === 'darwin') return { command: 'open', args: [openable] };
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', openable] };
  return { command: 'xdg-open', args: [openable] };
}

export function spawnBrowserCommand(command: BrowserCommand, onError?: (cause: unknown) => void): void {
  try {
    const child = spawn(command.command, [...command.args], { stdio: 'ignore', detached: true });
    child.on('error', (cause) => onError?.(cause));
    child.unref();
  } catch (cause) {
    onError?.(cause);
  }
}
