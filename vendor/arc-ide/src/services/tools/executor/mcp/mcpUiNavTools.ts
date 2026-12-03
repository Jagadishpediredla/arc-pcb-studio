/**
 * mcpUiNavTools.ts — Arc IDE AI UI Navigation & Headless Snip MCP Server Handler
 *
 * Exposes 3 tightly integrated tools under `mcp:arc-ui-navigation` / `ui_navigation`:
 *   1. `search_ui` — Token-efficient live DOM + static catalog discovery with `@eN` refs
 *   2. `ui_action` — Chained scripted UI navigation, clicks, fills, selects & silent ops
 *   3. `snip_ui`   — 100% silent headless image capture by tile/pane/ref/selector/quadrant/rect
 */

import { runSearchUi } from './uiNavInspector';
import { runUiAction } from './uiNavExecutor';
import { runSnipUi } from './uiNavCapture';

const UI_NAV_TOOL_NAMES = new Set([
  'search_ui',
  'ui_action',
  'snip_ui',
  'ui_capture',
  'ui_screenshot',
  'take_image',
]);

function stripMcpPrefix(toolName: string): string {
  return String(toolName || '')
    .trim()
    .replace(/^mcp__arc-ui-navigation__/i, '')
    .replace(/^mcp:arc-ui-navigation:/i, '')
    .replace(/^arc-ui-navigation:/i, '')
    .replace(/^mcp__ui_navigation__/i, '')
    .replace(/^mcp:ui_navigation:/i, '')
    .replace(/^ui_navigation:/i, '');
}

export function canHandleMcpUiNavTool(toolName: string): boolean {
  const clean = stripMcpPrefix(toolName).toLowerCase();
  return UI_NAV_TOOL_NAMES.has(clean);
}

export async function handleMcpUiNavTool(toolName: string, args: any = {}): Promise<string> {
  const clean = stripMcpPrefix(toolName).toLowerCase();

  switch (clean) {
    case 'search_ui':
      return await runSearchUi(args || {});
    case 'ui_action':
      return await runUiAction(args || {});
    case 'snip_ui':
    case 'ui_capture':
    case 'ui_screenshot':
    case 'take_image':
      return await runSnipUi(args || {});
    default:
      return `Error: Unknown arc-ui-navigation tool '${toolName}'. Valid tools: search_ui, ui_action, snip_ui.`;
  }
}
