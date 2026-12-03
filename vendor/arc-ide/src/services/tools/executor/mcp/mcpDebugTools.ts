import { mcpClientManager } from '../../../mcp/mcpClientManager';

/**
 * Niche hardware debug tools in the 'arc-debug' MCP server.
 * Dispatches first through the real 'arc-debug' stdio MCP server (`arc_debug_mcp.py`)
 * via `mcpClientManager.callTool('arc-debug', ...)`, with a fallback to the local
 * `hardwareDebugHandlers` bridge if the stdio process is not active.
 */
const MCP_DEBUG_TOOLS = new Set([
  // Strategy & Session Lifecycle
  'set_debug_strategy',
  'debug_start',
  'debug_stop',
  'debug_command',
  'debug_set_breakpoints',
  // PRO Silicon Trace (probe-rs SWD/JTAG/RTT)
  'debug_profile',
  'debug_trace',
  'debug_snapshot',
  'debug_crash',
  'read_mcu_registers',
  'trace_signals',
]);

export function canHandleMcpDebugTool(toolName: string): boolean {
  return MCP_DEBUG_TOOLS.has(toolName);
}

export async function handleMcpDebugTool(toolName: string, args: any): Promise<string> {
  if (!canHandleMcpDebugTool(toolName)) {
    return `Error: Unknown debug tool '${toolName}'.`;
  }

  let primaryError: string | null = null;
  try {
    const res = await mcpClientManager.callTool('arc-debug', toolName, args || {});
    if (!res.isError && res.content !== undefined) {
      return typeof res.content === 'string' ? res.content : JSON.stringify(res.content, null, 2);
    }
    const errText = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
    primaryError = errText;
    // Propagate explicit validation errors directly rather than falling back silently
    if (errText.includes('Invalid arguments')) {
      return errText.startsWith('Error:') ? errText : `Error: ${errText}`;
    }
  } catch (err: any) {
    primaryError = err?.message || String(err);
  }

  try {
    const modPath = '../../definitions/hardwareDebugTools';
    const mod = await import(/* @vite-ignore */ modPath);
    if (mod?.hardwareDebugHandlers?.[toolName]) {
      const result = await mod.hardwareDebugHandlers[toolName](args || {});
      return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    }
  } catch {
    // ignore if module not present in standalone mode
  }

  if (primaryError) {
    return primaryError.startsWith('Error:') ? primaryError : `Error: ${primaryError}`;
  }
  return `Error: Hardware debug tool '${toolName}' unavailable (arc-debug MCP not active).`;
}
