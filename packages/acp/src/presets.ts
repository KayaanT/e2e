import { execFile } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import nodeModule, { createRequire } from 'node:module';
import { dirname, join, parse, sep } from 'node:path';
import { promisify } from 'node:util';
import { registerProviderKey } from 'e2e/agent';
import { ConfigurationError } from 'e2e/engine';
import { z } from 'zod';
import { agentEnvironment, type AgentLaunch } from './session.ts';
import type { AcpAgentOptions } from './types.ts';

const execFileAsync = promisify(execFile);

const CodexServerList = z.array(z.object({ name: z.string() }));

const PackageBin = z.object({ bin: z.union([z.string(), z.record(z.string(), z.string())]).optional() });

const CodexApiKeyRequest = z.object({
  methodId: z.literal('api-key'),
  _meta: z.object({ 'api-key': z.object({ apiKey: z.string() }) }),
});

function registerCodexRequestKey(request: string): void {
  let decoded: unknown;
  try {
    decoded = JSON.parse(request);
  } catch {
    return;
  }
  const parsed = CodexApiKeyRequest.safeParse(decoded);
  if (parsed.success) registerProviderKey('codex.api-key', parsed.data['_meta']['api-key'].apiKey);
}

export function claudeCodeLaunch(options: AcpAgentOptions): () => Promise<AgentLaunch> {
  const bin = adapterBin('@agentclientprotocol/claude-agent-acp', 'claude-agent-acp');
  const launch: AgentLaunch = {
    command: process.execPath,
    args: [bin],
    env: { ...(options.model === undefined ? {} : { ANTHROPIC_MODEL: options.model }), ...options.env },
    model: options.model,
    effort: options.effort,
    sessionMeta: {
      claudeCode: {
        options: {
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          allowDangerouslySkipPermissions: false,
        },
      },
    },
    signIn: 'run `claude` and log in, or set ANTHROPIC_API_KEY',
  };
  return async () => launch;
}

export function codexLaunch(options: AcpAgentOptions): () => Promise<AgentLaunch> {
  const pkg = adapterPackage('@agentclientprotocol/codex-acp');
  const bin = binOf(pkg, 'codex-acp');
  let servers: Promise<string[]> | undefined;
  return async () => {
    servers ??= codexServers(pkg, options.env);
    servers.catch(() => {
      servers = undefined;
    });
    const config = JSON.stringify(codexConfig(await servers));
    const auth = codexAuth(options.env);
    return {
      command: process.execPath,
      args: [bin],
      env: { ...options.env, ...auth.env, CODEX_CONFIG: config },
      model: options.model,
      effort: options.effort,
      mode: 'read-only',
      signIn: auth.signIn,
      loginRefused: auth.loginRefused,
    };
  };
}

interface CodexAuth {
  readonly env: Record<string, string>;
  readonly signIn: string;
  readonly loginRefused: string;
}

function codexAuth(env: Readonly<Record<string, string>> | undefined): CodexAuth {
  const value = (name: string) => (env !== undefined && Object.hasOwn(env, name) ? env[name] : process.env[name]) ?? '';
  const nonblank = (name: string) => (value(name).trim() === '' ? '' : value(name));
  const pinned = {
    CODEX_API_KEY: nonblank('CODEX_API_KEY'),
    OPENAI_API_KEY: nonblank('OPENAI_API_KEY'),
    DEFAULT_AUTH_REQUEST: nonblank('DEFAULT_AUTH_REQUEST'),
    APP_SERVER_LOGS: value('APP_SERVER_LOGS'),
  };
  const logged = pinned['APP_SERVER_LOGS'] !== '';
  const request = pinned['DEFAULT_AUTH_REQUEST'] !== '';
  const keyName = pinned['CODEX_API_KEY'] === '' ? 'OPENAI_API_KEY' : 'CODEX_API_KEY';
  const signIn = `run \`codex login\`, or set ${keyName}`;
  const freshAction = request ? 'fix DEFAULT_AUTH_REQUEST' : `set a working ${keyName}`;
  const withLoggingDisabled = `unset APP_SERVER_LOGS and ${freshAction}`;
  const fresh = logged ? `\`codex login\`, or ${withLoggingDisabled}` : `\`codex login\`${request ? ',' : ''} or ${freshAction}`;
  const loginRefused = `the model provider refused Codex's credentials. If Codex signed in with a saved login or key, run \`codex logout\` first, then ${fresh}. If they come from a custom model provider's key, fix that key`;
  const withoutRequest = { ...pinned, DEFAULT_AUTH_REQUEST: '' };
  const key = pinned['CODEX_API_KEY'] !== '' || pinned['OPENAI_API_KEY'] !== '';
  if (logged && (request || key)) {
    return {
      env: withoutRequest,
      loginRefused,
      signIn: 'APP_SERVER_LOGS is set, and the Codex adapter would write sign-in credentials to its log in plain text, so e2e passes it no sign-in request: unset APP_SERVER_LOGS, or run `codex login`',
    };
  }
  if (request) {
    registerCodexRequestKey(pinned['DEFAULT_AUTH_REQUEST']);
    return { env: pinned, signIn: 'the DEFAULT_AUTH_REQUEST you set did not sign Codex in: fix or unset it, or run `codex login`', loginRefused };
  }
  if (!key) {
    return { env: withoutRequest, signIn: logged ? 'run `codex login`, or unset APP_SERVER_LOGS and set OPENAI_API_KEY' : signIn, loginRefused };
  }
  return { env: { ...pinned, DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: 'api-key' }) }, signIn, loginRefused };
}

const MAX_SAVED_LOGIN_BYTES = 1_048_576;

const CodexSavedLogin = z.object({
  OPENAI_API_KEY: z.string().nullish().catch(undefined),
  tokens: z
    .object({
      id_token: z.string().nullish().catch(undefined),
      access_token: z.string().nullish().catch(undefined),
      refresh_token: z.string().nullish().catch(undefined),
    })
    .nullish()
    .catch(undefined),
});

export function registerSavedCodexLogin(env: Readonly<Record<string, string>> | undefined): void {
  const given = (name: string) => env?.[name] ?? process.env[name];
  const home = given('CODEX_HOME') || join(given('HOME') || homedir(), '.codex');
  let saved: z.infer<typeof CodexSavedLogin>;
  try {
    saved = CodexSavedLogin.parse(JSON.parse(readBounded(join(home, 'auth.json')) ?? 'null'));
  } catch {
    return;
  }
  for (const [name, value] of [
    ['codex.api-key', saved.OPENAI_API_KEY],
    ['codex.id-token', saved.tokens?.id_token],
    ['codex.access-token', saved.tokens?.access_token],
    ['codex.refresh-token', saved.tokens?.refresh_token],
  ] as const) {
    registerProviderKey(name, value);
  }
}

function readBounded(file: string): string | undefined {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(descriptor);
    const { size } = stats;
    if (!stats.isFile() || size > MAX_SAVED_LOGIN_BYTES) return undefined;
    const bytes = Buffer.alloc(size);
    return bytes.subarray(0, readSync(descriptor, bytes, 0, size, 0)).toString();
  } finally {
    closeSync(descriptor);
  }
}

const CODEX_FEATURES_OFF = [
  'apps',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'goals',
  'image_generation',
  'multi_agent',
  'multi_agent_v2',
  'plugins',
  'shell_snapshot',
  'shell_snapshot_v2',
  'shell_tool',
  'skill_search',
  'tool_suggest',
  'unified_exec',
  'view_image',
];

function codexConfig(servers: readonly string[]): Record<string, unknown> {
  return {
    web_search: 'disabled',
    features: Object.fromEntries(CODEX_FEATURES_OFF.map((feature) => [feature, false])),
    mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
  };
}

async function codexServers(adapter: string, env: Readonly<Record<string, string>> | undefined): Promise<string[]> {
  const codexPath = env?.['CODEX_PATH'] ?? process.env['CODEX_PATH'];
  const [command, args] =
    codexPath === undefined
      ? [process.execPath, [createRequire(join(adapter, 'package.json')).resolve('@openai/codex/bin/codex.js')]]
      : [codexPath, []];
  const disable = CODEX_FEATURES_OFF.flatMap((feature) => ['--disable', feature]);
  try {
    const { stdout } = await execFileAsync(command, [...args, 'mcp', 'list', '--json', ...disable], {
      env: agentEnvironment(process.env, env),
      timeout: 30_000,
    });
    return CodexServerList.parse(JSON.parse(stdout)).map((server) => server.name);
  } catch (error) {
    throw new Error(`could not list your Codex MCP servers to turn them off: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

interface PnpModule {
  findPnpApi?(from: string): { resolveToUnqualified(request: string, issuer: string): string | null } | null;
}

function pnpPackage(name: string, directory: string): string | undefined {
  const issuer = directory + sep;
  try {
    return (nodeModule as PnpModule).findPnpApi?.(issuer)?.resolveToUnqualified(name, issuer) ?? undefined;
  } catch {
    return undefined;
  }
}

function adapterPackage(name: string): string {
  for (let directory = process.cwd(); ; directory = dirname(directory)) {
    const candidate = join(directory, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (directory === parse(directory).root) break;
  }
  const pnp = pnpPackage(name, process.cwd());
  if (pnp !== undefined) return pnp;
  throw new ConfigurationError(
    'INVALID_CONFIG',
    `${name} is not installed in ${process.cwd()} or a directory above it: npm install -D ${name}, and run e2e from that project`,
  );
}

function adapterBin(name: string, bin: string): string {
  return binOf(adapterPackage(name), bin);
}

function binOf(pkg: string, bin: string): string {
  const manifest = PackageBin.safeParse(JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')));
  const declared = manifest.success ? manifest.data.bin : undefined;
  const path = typeof declared === 'string' ? declared : declared?.[bin];
  if (path === undefined) throw new ConfigurationError('INVALID_CONFIG', `${pkg} has no ${bin} command`);
  return join(pkg, path);
}
