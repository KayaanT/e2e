import type { SpawnedCommand } from '../config/command.ts';
import type { ResolvedTarget } from '../config/project.ts';
import { canonicalDigest } from '@e2e-dev/core/lib/internal/ids';

export interface DeclaredCommand {
  readonly label: string;
  readonly command: SpawnedCommand;
  readonly readyUrl: string;
  readonly key: string;
  readonly targetNames: readonly string[];
}

export function declaredCommands(targets: readonly ResolvedTarget[], envs: ReadonlyMap<string, Readonly<Record<string, string>>>): readonly DeclaredCommand[] {
  const commands = new Map<string, DeclaredCommand & { targetNames: string[] }>();

  for (const target of targets) {
    const { command: declared, readyUrl } = target.app;

    if (declared === undefined || readyUrl === undefined) {
      continue;
    }

    const { env, ...rest } = declared;
    const command: SpawnedCommand = { ...rest, env: typeof env === 'function' ? envs.get(target.name) : env };
    const key = canonicalDigest(command);
    const existing = commands.get(key);

    if (existing !== undefined) {
      existing.targetNames.push(target.name);
    } else {
      commands.set(key, { label: `target "${target.name}" command`, command, readyUrl, key, targetNames: [target.name] });
    }
  }

  return [...commands.values()];
}
