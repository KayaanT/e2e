import type { ToolCallUpdate } from '@agentclientprotocol/sdk/unstable';

/** Tool kinds that need an explicit MCP marker. */
const BUILT_IN_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'think', 'switch_mode']);

/**
 * Whether a tool call is one of ours. ACP has no standard field for the MCP
 * server behind a call. Agents report it in extension metadata, a
 * namespaced tool name, or a structured input envelope.
 */
export type ToolIdentity = (
  call: Partial<ToolCallUpdate>,
  requestMeta: Record<string, unknown> | undefined,
  server: string,
  tools: ReadonlySet<string>,
) => boolean | undefined;

export function allowsStepTool(
  toolCall: Partial<ToolCallUpdate>,
  requestMeta: Record<string, unknown> | undefined,
  serverName: string,
  ours: ReadonlySet<string>,
): boolean {
  const meta = toolCall['_meta'];
  const claudeCode = meta?.['claudeCode'];
  if (claudeCode !== undefined) {
    return recordOf(claudeCode) && isNamedTool(claudeCode['toolName'], `mcp__${serverName}__`, ours);
  }
  const address = mcpAddressOf(toolCall.rawInput);
  const addressedEnvelope = address?.server === serverName && ours.has(address.tool)
    && recordOf(toolCall.rawInput) && Object.keys(toolCall.rawInput).every((key) => MCP_CALL_FIELDS.has(key));
  if (meta?.['is_mcp_tool_call'] === true || requestMeta?.['is_mcp_tool_approval'] === true) return addressedEnvelope;
  if (toolCall.kind != null && BUILT_IN_KINDS.has(toolCall.kind)) return false;
  return addressedEnvelope;
}

/** Checks a programmatic MCP name against the injected server and tool catalog. */
export function isNamedTool(name: unknown, prefix: string, ours: ReadonlySet<string>): boolean {
  return typeof name === 'string' && name.startsWith(prefix) && ours.has(name.slice(prefix.length));
}

/** Whether a protocol field is a JSON object. */
export function recordOf(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

/** Returns null for an invalid address and undefined when there are no routing fields. */
export function mcpAddressOf(input: unknown): { server: string; tool: string } | null | undefined {
  if (!recordOf(input)) return undefined;
  const servers = [input['server'], input['serverName'], input['server_name']].filter((value) => value !== undefined);
  const tools = [input['tool'], input['toolName'], input['tool_name']].filter((value) => value !== undefined);
  if (servers.length === 0 && tools.length === 0) return undefined;
  const [server] = servers;
  const [tool] = tools;
  if (typeof server !== 'string' || typeof tool !== 'string'
      || !servers.every((value) => value === server) || !tools.every((value) => value === tool)) return null;
  return { server, tool };
}

/** The fields of an MCP call's raw input as adapters report it. */
const MCP_CALL_FIELDS = new Set(['server', 'serverName', 'server_name', 'tool', 'toolName', 'tool_name', 'arguments', 'args', 'input']);
