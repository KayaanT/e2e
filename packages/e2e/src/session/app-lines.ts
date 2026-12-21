import type { ResolvedTarget } from '../config/project.ts';
import type { TargetSession } from '@e2e-dev/core/lib/engine/surface';
import { printableUrl } from '@e2e-dev/core/lib/internal/urls';
import type { CommandConfig } from '../types/project.ts';

export function appLines(
  target: ResolvedTarget,
  session: Pick<TargetSession, 'app' | 'verbs'>,
  ranTest: boolean,
  services: readonly string[],
  opened: readonly string[] = [],
  openedApp = false,
): string[] {
  const { app } = target;
  const lines: string[] = [];

  if (app.base !== undefined) {
    const assigned = app.portRequest?.port;

    lines.push(`App: ${app.base.href}${assigned === undefined ? '' : ` (port ${assigned}, assigned for the declared port 0)`}.`);
  } else {
    const canLaunchApp = app.appIdentity !== undefined || (session.app.hasOpen && !session.verbs.has('navigate'));
    if (openedApp || (ranTest && canLaunchApp)) {
      const pinned = app.appIdentity ?? `the app engine ${target.engine.name} launches`;

      lines.push(ranTest ? `App: ${pinned}.` : `App: ${pinned}${howOpened(opened)}`);
    }
  }

  if (services.length > 0) {
    lines.push(`Services: ${services.join(', ')}. Every session open on this config file that uses one of them shares it.`);
  }

  if (app.command !== undefined && app.readyUrl !== undefined) {
    const outside = services.length > 0 ? '' : '; a database or other service the app uses runs outside e2e';

    lines.push(`Process: ${describeCommand(app.command, app.readyUrl)} e2e starts no other app process for this session${outside}.`);
  } else if (app.base !== undefined) {
    lines.push('Process: none; the target declares no app.command, so the app runs outside e2e.');
  }

  return lines;
}

function howOpened(opened: readonly string[]): string {
  if (opened.length === 0) return ', launched fresh.';
  return `; ${opened.map(sentence).join(' ')}`;
}

function sentence(line: string): string {
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

function describeCommand(command: CommandConfig, readyUrl: string): string {
  const facts = [`ready at ${printableUrl(readyUrl)}`];
  if (command.reuseExisting === true) facts.push('reuseExisting: a server already answering there is used instead of starting one');
  const env = typeof command.env === 'function' ? undefined : Object.keys(command.env ?? {});
  if (env === undefined) facts.push('env from a function');
  else if (env.length > 0) facts.push(`env ${env.join(', ')}`);
  if (command.inheritEnv !== undefined && command.inheritEnv.length > 0) facts.push(`inherits ${command.inheritEnv.join(', ')}`);
  if (command.cwd !== undefined) facts.push(`cwd ${command.cwd}`);
  if (command.log !== undefined) facts.push(`log ${command.log}`);
  return `app.command ${JSON.stringify(command.executable)} (${facts.join('; ')}).`;
}
