import path from 'node:path';
import { discoverConfig, loadConfigModule, missingConfigError } from '../config/load.ts';
import { resolveConfig, type ResolvedRunConfig } from '../config/resolve-run.ts';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';
import { sessionHints, type SessionGateway } from '../session-tools/surface.ts';
import { loadEngine, type EngineLookup, type FactoryRef } from './default-engine.ts';

export interface ProjectOptions {
  readonly cwd: string;
  readonly configPath?: string | undefined;
}

export type LoadedConfig = ResolvedRunConfig & { readonly configPath: string };

export function locateProjectConfig(options: ProjectOptions & { readonly gateway?: SessionGateway | undefined }): string {
  const { configPath } = discoverConfig(options.cwd, options.configPath);
  if (configPath === undefined) {
    throw missingConfigError(options.cwd, sessionHints(options.gateway ?? 'mcp').missingConfigHint);
  }
  return configPath;
}

export interface EngineSession extends FactoryRef {
  readonly app?: Readonly<Record<string, unknown>> | undefined;
}

export function refuseEngineWithConfig(cwd: string, configPath: string | undefined, gateway: SessionGateway = 'mcp'): void {
  const found = discoverConfig(cwd, configPath).configPath;
  if (found === undefined) return;
  const hints = sessionHints(gateway);
  throw new ConfigurationError('INVALID_ARGUMENT', `${hints.openName}: ${hints.engineWithConfig(found)}`);
}

export async function loadEngineConfig(
  options: ProjectOptions & { readonly env: NodeJS.ProcessEnv; readonly gateway?: SessionGateway | undefined } & Pick<EngineLookup, 'enginesDir'>,
  session: EngineSession,
): Promise<ResolvedRunConfig> {
  const gateway = options.gateway ?? 'mcp';
  refuseEngineWithConfig(options.cwd, options.configPath, gateway);
  const engine = await loadEngine(session, { cwd: options.cwd, enginesDir: options.enginesDir, gateway });
  return resolveConfig(
    { targets: [{ engine, ...(session.app === undefined ? {} : { app: session.app }) }] },
    { projectRoot: path.resolve(options.cwd), env: options.env },
  );
}

export async function loadProjectConfig(configPath: string, env: NodeJS.ProcessEnv, graph: string): Promise<LoadedConfig> {
  const raw = await loadConfigModule(configPath, { graph });
  return { ...resolveConfig(raw, { projectRoot: path.dirname(configPath), configPath, env }), configPath };
}
