import type { DriverFailure, RawWindow } from './driver.ts';
import { alive } from './launch-ownership.ts';
import type { ProjectedScreen } from './nodes.ts';

export interface WindowsRead {
  readonly windows: readonly RawWindow[];
  readonly candidates: number;
  readonly failures: readonly DriverFailure[];
  readonly screen?: ProjectedScreen;
}

export function describeLastRead(read: WindowsRead | DriverFailure | undefined, cutOff = false): string {
  if (read === undefined) return 'no read of its windows finished';
  const subject = cutOff ? 'the last read that finished' : 'the last read';
  const failed = (failure: DriverFailure, by = 'the last read'): string => `${by} failed with ${failure.code} (${failure.message.replace(/\.$/, '')})`;
  if (read instanceof Error) return failed(read, subject);
  const listed = read.windows.length;
  const unreadable = read.windows.filter((window) => window.accessible === false).length + read.failures.length;
  const rootless = read.screen?.rootUnread === true ? ', 1 whose root element did not answer' : '';
  const dialogs = read.windows.filter((window) => window.system === true).length;
  const system = dialogs === 0 ? '' : `, ${dialogs === 1 ? '1 a system dialog' : `${dialogs} system dialogs`}`;
  const failure = read.failures.at(-1);
  return `${subject} listed ${listed} ${listed === 1 ? 'window' : 'windows'}, ${unreadable} unreadable${rootless}${system}${failure === undefined ? '' : `; ${failed(failure)}`}`;
}

export function handOffClause(lead: string, before: readonly number[]): string {
  const copies = before.filter(alive);
  if (copies.length === 0) return '';
  const one = copies.length === 1;
  const running = one ? `a copy of it was already running (process ${copies[0]})` : `copies of it were already running (processes ${copies.join(', ')})`;
  return `${lead}${running}, and an app that runs one copy at a time hands the launch to ${one ? 'that copy' : 'a running copy'} and exits. If this app does, quit the running ${one ? 'copy' : 'copies'} first, or drive ${one ? 'it' : 'one'} with desktop({ attach: true }): otherwise the engine drives only a copy it launched`;
}

export function secondCopyClause(lead: string, before: readonly number[], launchArguments: boolean): string {
  const copies = before.filter(alive);
  if (copies.length === 0) return '';
  const one = copies.length === 1;
  const running = one ? `a copy of it is already running (process ${copies[0]})` : `copies of it are already running (processes ${copies.join(', ')})`;
  const attach = launchArguments ? 'remove the target\'s launchArguments, which no running copy can be given, and work' : 'work';
  return `${lead}${running}, and an app that always runs, such as Finder, starts no second copy. If this app does, ${attach} in the running ${one ? 'copy' : 'one'} from an e2e mcp session with desktop({ attach: true })`;
}
