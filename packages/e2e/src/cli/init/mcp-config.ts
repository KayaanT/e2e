import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execArgv, type ProjectManager } from '../../internal/package-manager.ts';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';
import { realpathOfExisting } from '@e2e-dev/core/lib/internal/paths';
import { MCP_LOCATIONS } from './choices.ts';
import { readCodexConfig, updateCodexConfig } from './codex-config.ts';

const MCP_SERVER_NAME = 'e2e';

type McpProject = Pick<ProjectManager, 'manager' | 'yarnBerry'>;

export interface McpRegistration {
  readonly relative: string;
  readonly existing: boolean;
  readonly absolute: string;
  readonly content: string;
}

export interface McpLink {
  readonly relative: string;
  readonly target: string;
}

export interface McpPlan {
  readonly registrations: readonly McpRegistration[];
  readonly links: readonly McpLink[];
}

interface McpConfigDocument {
  mcpServers?: Record<string, unknown>;
  mcp_servers?: Record<string, unknown>;
  [key: string]: unknown;
}

function readDocument(absolute: string): McpConfigDocument | undefined {
  if (!existsSync(absolute)) return undefined;
  const text = readFileSync(absolute, 'utf8');
  let parsed: unknown;
  const toml = absolute.endsWith('.toml');
  try {
    if (toml) parsed = readCodexConfig(text);
    else parsed = text.trim() === '' ? {} : JSON.parse(text);
  } catch (cause) {
    throw new Error(`${absolute} is not valid ${toml ? 'TOML' : 'JSON'}; fix it or remove it before registering the MCP server`, { cause });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${absolute} must hold a JSON object with a "mcpServers" map`);
  }
  return parsed as McpConfigDocument;
}

export function linkOnPath(cwd: string, target: string): McpLink | undefined {
  let current = cwd;
  for (const segment of path.relative(cwd, target).split(path.sep)) {
    current = path.join(current, segment);
    let entry;
    try {
      entry = lstatSync(current);
    } catch {
      return undefined;
    }
    if (entry.isSymbolicLink()) {
      return { relative: path.relative(cwd, current).split(path.sep).join('/'), target: realpathOfExisting(current) };
    }
  }
  return undefined;
}

export function findRegisteredMcpFiles(cwd: string): string[] {
  return MCP_LOCATIONS.map((location) => location.file).filter((file) => {
    if (linkOnPath(cwd, path.join(cwd, file)) !== undefined) return false;
    try {
      const document = readDocument(path.join(cwd, file));
      const servers = file.endsWith('.toml') ? document?.mcp_servers : document?.mcpServers;
      return typeof servers === 'object' && servers !== null && MCP_SERVER_NAME in servers;
    } catch {
      return false;
    }
  });
}

function mcpLaunch(project: McpProject, existing: unknown): { readonly command: string; readonly args: readonly string[] } {
  const { command, args } = execArgv(project);
  return { command, args: [...args, 'e2e', 'mcp', ...serverArguments(existing)] };
}

function serverArguments(existing: unknown): readonly string[] {
  const args: unknown = isPlainObject(existing) ? existing['args'] : undefined;
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return [];
  const server = args.findIndex((arg, index) => /^e2e(?:@.+)?$/u.test(arg) && args[index + 1] === 'mcp');
  return server === -1 ? [] : args.slice(server + 2);
}

export function planMcpRegistration(cwd: string, files: readonly string[], project: McpProject): McpPlan {
  const registrations: McpRegistration[] = [];
  const links: McpLink[] = [];
  for (const file of files) {
    const link = linkOnPath(cwd, path.join(cwd, file));
    if (link !== undefined) {
      links.push(link);
      continue;
    }
    const absolute = path.join(cwd, file);
    const document = readDocument(absolute) ?? {};
    const serverKey = file.endsWith('.toml') ? 'mcp_servers' : 'mcpServers';
    const servers =
      typeof document[serverKey] === 'object' && document[serverKey] !== null && !Array.isArray(document[serverKey])
        ? document[serverKey]
        : {};
    const existing = servers[MCP_SERVER_NAME];
    const launch = mcpLaunch(project, existing);
    const entry = isPlainObject(existing) ? { ...existing, ...launch } : launch;
    if (JSON.stringify(existing) === JSON.stringify(entry)) continue;
    const merged: McpConfigDocument = { ...document, mcpServers: { ...servers, [MCP_SERVER_NAME]: entry } };
    const original = existsSync(absolute) ? readFileSync(absolute, 'utf8') : undefined;
    const indent = original?.match(/\n([\t ]+)"/)?.[1] ?? '  ';
    registrations.push({
      relative: file,
      existing: original !== undefined,
      absolute,
      content: file.endsWith('.toml') ? updateCodexConfig(original ?? '', launch) : `${JSON.stringify(merged, null, indent)}\n`,
    });
  }
  return { registrations, links };
}
