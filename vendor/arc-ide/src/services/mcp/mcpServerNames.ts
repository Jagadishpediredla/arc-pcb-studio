export const CANONICAL_MCP_SERVER_NAMES = [
  'arc-browser',
  'arc-debug',
  'arc-ui-navigation',
  'arc-mcad',
  'arc-pcb',
  'arc-3d',
  'arc-stages',
  'knowledge',
  'media',
] as const;

export type CanonicalMcpServerName = (typeof CANONICAL_MCP_SERVER_NAMES)[number];

const CANONICAL_MCP_SERVER_SET = new Set<string>(CANONICAL_MCP_SERVER_NAMES);

// Legacy key migration map for persisted ~/.arc/mcp.json files only.
// Never expose legacy aliases in schemas, tool lists, or prompts.
const LEGACY_SERVER_MIGRATION_MAP: Record<string, string> = {
  hardware_debug: 'arc-debug',
  ui_navigation: 'arc-ui-navigation',
  browse: 'arc-browser',
  mcad: 'arc-mcad',
  pcb: 'arc-pcb',
  '3d': 'arc-3d',
  stages: 'arc-stages',
};

export function isCanonicalMcpServerName(name: string): name is CanonicalMcpServerName {
  return CANONICAL_MCP_SERVER_SET.has(String(name || '').trim());
}

export function normalizeMcpServerName(raw: string): string {
  const clean = String(raw || '').trim();
  if (CANONICAL_MCP_SERVER_SET.has(clean)) return clean;
  return Object.hasOwn(LEGACY_SERVER_MIGRATION_MAP, clean)
    ? LEGACY_SERVER_MIGRATION_MAP[clean]
    : clean;
}
