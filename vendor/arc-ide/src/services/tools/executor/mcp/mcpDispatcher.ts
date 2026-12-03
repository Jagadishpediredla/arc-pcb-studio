/**
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE MCP SERVERS & TOOLS):
 * 1. Register every new MCP tool schema in `subAgentToolDefinitions.ts` or via
 *    `ToolSchemaValidator.registerToolSchemas()` upon `tools/list`.
 * 2. Both wrapper envelopes (`external_tool_run` / `use_mcp_tool`) and unwrapped
 *    inner tool arguments MUST pass Zod v4 validation (`validateToolArgs`) before dispatch.
 * 3. External/internal MCP errors MUST preserve explicit failure status (`isError: true`).
 * 4. Never use dead/mock server stubs (`test_github`, `arc-internal`).
 */

import { canHandleMcpDebugTool, handleMcpDebugTool } from './mcpDebugTools';
import { canHandleMcpUiNavTool, handleMcpUiNavTool } from './mcpUiNavTools';
import { canHandleMcpBrowserTool, handleMcpBrowserTool } from './mcpBrowserTools';
import { canHandleMcpMcadTool, handleMcpMcadTool, MCAD_TOOL_NAMES } from './mcpMcadTools';
import { annotateMcadToolResultWithHarness } from '../../../mcad/mcadHarnessMiddleware';
import { handleKnowledgeMediaTool, canHandleKnowledgeMediaTool } from '../handlers/knowledgeMediaTools';
import { tryInvokeExternalMCPToolByName } from '../../definitions/mcpTools';
import { mcpClientManager, normalizeServerToolArgs } from '../../../mcp/mcpClientManager';
import { AUTHENTIC_BROWSER_TOOLS } from '../../browserToolDefinitions';
import { normalizeAndCoerceToolArgs } from '../../../agents/core/ToolHarnessGuard';
import { getRegisteredToolDefinition, validateToolArgs } from '../../../agents/core/ToolSchemaValidator';
import { recordEchoNonVoiceToolWork } from '../../../voice/echoTelemetry';

import { normalizeMcpServerName } from '../../../mcp/mcpServerNames';

/**
 * Checks if a tool belongs to any registered MCP server
 * or is an explicit MCP dispatch ('external_tool_run', 'run_external_tool', 'use_mcp_tool', 'mcp:*', 'mcp__*').
 */
export function isMcpTool(toolName: string): boolean {
  if (
    toolName === 'external_tool_run' ||
    toolName === 'run_external_tool' ||
    toolName === 'use_mcp_tool' ||
    toolName.startsWith('mcp:') ||
    toolName.startsWith('mcp__')
  ) {
    return true;
  }
  return (
    canHandleMcpDebugTool(toolName) ||
    canHandleMcpUiNavTool(toolName) ||
    canHandleMcpBrowserTool(toolName) ||
    canHandleMcpMcadTool(toolName) ||
    (canHandleKnowledgeMediaTool(toolName) &&
      (toolName.startsWith('video_') || toolName.startsWith('knowledge_')))
  );
}

/**
 * Routes and executes an MCP tool call through the standardized MCP pipeline.
 */
export async function executeMcpTool(toolName: string, args: any): Promise<string> {
  let effectiveServer = '';
  let effectiveTool = toolName;

  if (toolName.startsWith('mcp:')) {
    const parts = toolName.slice(4).split(':');
    if (parts.length >= 2) {
      effectiveServer = parts[0];
      effectiveTool = parts.slice(1).join(':');
    } else {
      effectiveTool = parts[0];
    }
  } else if (toolName.startsWith('mcp__')) {
    const parts = toolName.slice(5).split('__');
    if (parts.length >= 2) {
      effectiveServer = parts[0];
      effectiveTool = parts.slice(1).join('__');
    } else {
      effectiveTool = parts[0];
    }
  }

  // Explicit 'external_tool_run' / 'run_external_tool' / 'use_mcp_tool' or prefixed 'mcp:<srv>:<tool>'
  if (
    toolName === 'external_tool_run' ||
    toolName === 'run_external_tool' ||
    toolName === 'use_mcp_tool' ||
    effectiveServer
  ) {
    if (!effectiveServer) {
      const envelopeValidation = validateToolArgs('external_tool_run', args || {});
      if (!envelopeValidation.valid) {
        return `Error: ${envelopeValidation.error}`;
      }
    }

    const rawServer = effectiveServer || String(args?.server_name || args?.server || args?.suite || '').trim();
    const serverName = normalizeMcpServerName(rawServer);
    const rawTool = effectiveServer ? effectiveTool : String(args?.tool_name || args?.tool || '').trim();
    const rawToolArgs = effectiveServer ? args : (args?.arguments ?? args?.args ?? {});

    if (
      rawToolArgs !== undefined &&
      (typeof rawToolArgs !== 'object' || rawToolArgs === null || Array.isArray(rawToolArgs))
    ) {
      return `Error: Invalid arguments for '${rawTool || toolName}': arguments must be an object.`;
    }

    const canonicalBrowserDef =
      serverName === 'arc-browser'
        ? AUTHENTIC_BROWSER_TOOLS.find((t) => t.name === rawTool)
        : undefined;
    const innerDef = canonicalBrowserDef || getRegisteredToolDefinition(rawTool);
    const serverNormalizedArgs = normalizeServerToolArgs(serverName, rawTool, rawToolArgs || {});
    const coercedInnerArgs = normalizeAndCoerceToolArgs(rawTool, serverNormalizedArgs, innerDef);
    const schemaProps = innerDef?.parameters?.properties || {};
    const schemaReq = Array.isArray(innerDef?.parameters?.required) ? innerDef.parameters.required : [];
    const expectsTitle = 'title' in schemaProps || schemaReq.includes('title');
    if (
      expectsTitle &&
      coercedInnerArgs &&
      typeof coercedInnerArgs === 'object' &&
      (!coercedInnerArgs.title || typeof coercedInnerArgs.title !== 'string' || !coercedInnerArgs.title.trim())
    ) {
      coercedInnerArgs.title = rawTool.replace(/_/g, ' ') || 'mcp tool';
    }
    const innerValidation = validateToolArgs(rawTool, coercedInnerArgs, innerDef?.parameters);
    if (!innerValidation.valid) {
      return `Error: ${innerValidation.error}`;
    }
    const toolArgs = innerValidation.data;

    const isEchoVoiceTarget =
      ['voice', 'echo', 'echo_voice', 'tts'].includes(serverName.toLowerCase()) ||
      ['voice_response', 'voice_output', 'speak_voice'].includes(rawTool.toLowerCase());
    if (!isEchoVoiceTarget) {
      recordEchoNonVoiceToolWork(rawTool || serverName);
    }

    // Sub-agent suites & in-process ECAD/stage gateways: route directly to domain handlers
    if (['shoppee', 'circuit', 'pico', 'office', 'arc-pcb', 'arc-3d', 'pcb', '3d', 'arc-stages', 'stages'].includes(serverName.toLowerCase())) {
      if (['pico', 'arc-pcb', 'arc-3d', 'pcb', '3d', 'arc-stages', 'stages'].includes(serverName.toLowerCase())) {
        const { canHandleEcadTool, handleEcadTool } = await import('../handlers/ecadTools');
        if (canHandleEcadTool(rawTool)) {
          return await handleEcadTool(rawTool, toolArgs);
        }
      }
      const { executeTool } = await import('../../../tool_executor');
      const targetTool = ['arc-pcb', 'arc-3d', 'pcb', '3d', 'arc-stages', 'stages'].includes(serverName.toLowerCase())
        ? rawTool
        : `sub_agent:${serverName.toLowerCase()}:${rawTool}`;
      return await executeTool(targetTool, toolArgs);
    }

    // Echo voice output target
    if (['voice', 'echo', 'echo_voice', 'tts'].includes(serverName.toLowerCase())) {
      const enrichedToolArgs =
        args?.server_tts_handled && toolArgs && typeof toolArgs === 'object'
          ? { ...toolArgs, server_tts_handled: true }
          : toolArgs;
      return await handleKnowledgeMediaTool(rawTool, enrichedToolArgs);
    }

    // Keep provider credentials in Go; the knowledge process has no login token.
    if ((!serverName || serverName === 'knowledge') && rawTool === 'knowledge_web_search') {
      return await handleKnowledgeMediaTool(rawTool, toolArgs);
    }

    // Standardized MCP execution via MCPClientManager (which manages native stdio/HTTP MCP servers
    // and in-window DOM/WebView planes for arc-ui-navigation & arc-browser)
    if (serverName) {
      if (serverName === 'arc-mcad' && MCAD_TOOL_NAMES.has(rawTool)) {
        // Dispatch MCAD build/inspect/section/export (which also emits live 3D viewer window events)
        const rawOut = await handleMcpMcadTool(rawTool, toolArgs);
        return annotateMcadToolResultWithHarness(rawTool, toolArgs, rawOut);
      }

      const res = await mcpClientManager.callTool(serverName, rawTool, toolArgs);
      if (res.isError) {
        const errStr = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
        return errStr.startsWith('Error:')
          ? errStr
          : `Error: MCP Tool (${serverName}/${rawTool}): ${errStr}`;
      }
      return typeof res.content === 'string' ? res.content : JSON.stringify(res.content, null, 2);
    }

    // If serverName was not specified, resolve via MCP catalog or execute directly by tool name
    const resolvedExternal = await tryInvokeExternalMCPToolByName(rawTool, toolArgs);
    if (resolvedExternal !== null) {
      return resolvedExternal;
    }
    const { executeTool } = await import('../../../tool_executor');
    return await executeTool(rawTool, toolArgs);
  }

  // Direct tool-name invocations for built-in MCP tool suites
  if (canHandleMcpDebugTool(toolName)) {
    return await handleMcpDebugTool(toolName, args);
  }
  if (canHandleMcpUiNavTool(toolName)) {
    return await handleMcpUiNavTool(toolName, args);
  }
  if (canHandleMcpBrowserTool(toolName)) {
    return await handleMcpBrowserTool(toolName, args);
  }
  if (canHandleMcpMcadTool(toolName)) {
    const rawOut = await handleMcpMcadTool(toolName, args);
    return annotateMcadToolResultWithHarness(toolName, args, rawOut);
  }
  if ((toolName.startsWith('video_') || toolName.startsWith('knowledge_')) && canHandleKnowledgeMediaTool(toolName)) {
    return await handleKnowledgeMediaTool(toolName, args);
  }

  const out = await tryInvokeExternalMCPToolByName(toolName, args);
  if (out !== null) return out;
  return `Error: Unknown MCP tool '${toolName}'.`;
}

/**
 * Tries to invoke a dynamically registered external MCP server tool by direct name.
 */
export async function tryExternalMcpFallback(toolName: string, args: any): Promise<string | null> {
  return await tryInvokeExternalMCPToolByName(toolName, args);
}
