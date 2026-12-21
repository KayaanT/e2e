export const CI_IDS = ['github-actions', 'gitlab'] as const;

export type CiId = (typeof CI_IDS)[number];
export type CiChoice = CiId | 'none';

interface McpLocation {
  readonly file: string;
  readonly hint: string;
}

export const MCP_LOCATIONS = [
  { file: '.mcp.json', hint: 'Claude Code' },
  { file: '.cursor/mcp.json', hint: 'Cursor' },
  { file: '.codex/config.toml', hint: 'Codex' },
] as const satisfies readonly McpLocation[];
