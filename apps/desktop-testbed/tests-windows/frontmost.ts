import { execFileSync } from 'node:child_process';

/** The testbed app's process name on Windows. */
export const TESTBED_APP = 'SignInForm';

const SCRIPT = [
  "Add-Type -Namespace E2E -Name Front -MemberDefinition '",
  '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();',
  '[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr window, out int pid);',
  "';",
  '$id = 0;',
  '[void][E2E.Front]::GetWindowThreadProcessId([E2E.Front]::GetForegroundWindow(), [ref]$id);',
  "if ($id -ne 0) { (Get-Process -Id $id).ProcessName }",
].join(' ');

/** The process name of the window in front, from `GetForegroundWindow`; undefined when no window is. */
export function frontmost(): string | undefined {
  const name = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { encoding: 'utf8' }).trim();
  return name === '' ? undefined : name;
}
