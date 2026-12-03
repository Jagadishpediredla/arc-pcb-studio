/**
 * MCPClientManager — Official Model Context Protocol (MCP) Client Manager
 *
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE MCP SERVERS):
 * - Spawns persistent external MCP servers defined in ~/.arc/mcp.json via Rust stdio or Streamable HTTP bridge
 * - Registers all discovered `tools/list` JSON Schemas in `ToolSchemaValidator`
 * - Validates `callTool` inputs with Zod v4 before native IPC invocation
 * - Preserves multi-part MCP content (`text`, `image` -> `__arc_tool_image__`, `resource`)
 * - Preserves authentic error propagation (`isExplicitToolErrorText`) & truncates oversized outputs
 */

import { invoke } from '@tauri-apps/api/core';
import { normalizeMcpServerName } from './mcpServerNames';
import { localADK } from '../local_adk';
import {
  AUTHENTIC_HARDWARE_DEBUG_TOOLS,
  AUTHENTIC_UI_NAVIGATION_TOOLS,
  AUTHENTIC_MCAD_TOOLS,
  AUTHENTIC_BROWSER_TOOLS,
  AUTHENTIC_MEDIA_TOOLS,
  AUTHENTIC_KNOWLEDGE_TOOLS,
} from '../tools/subAgentToolDefinitions';
import { isExplicitToolErrorText, truncateMiddleText } from '../agents/core/ExecutionPolicyGuard';
import { registerToolSchemas, validateToolArgs } from '../agents/core/ToolSchemaValidator';
import type { StoredToolDefinition } from '../tools/toolDirectoryService';

export interface MCPServerConfig {
  type?: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  description?: string;
}

export interface MCPConfigFile {
  mcpServers: Record<string, MCPServerConfig>;
}

export interface MCPToolDefinition {
  name: string;
  description?: string;
  inputSchema: any;
}

const BUILTIN_SERVER_CATALOGS: Record<string, StoredToolDefinition[]> = {
  'arc-debug': AUTHENTIC_HARDWARE_DEBUG_TOOLS,
  'arc-ui-navigation': AUTHENTIC_UI_NAVIGATION_TOOLS,
  'arc-mcad': AUTHENTIC_MCAD_TOOLS,
  'arc-browser': AUTHENTIC_BROWSER_TOOLS,
  media: AUTHENTIC_MEDIA_TOOLS,
  knowledge: AUTHENTIC_KNOWLEDGE_TOOLS,
};

function hasTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
  );
}

async function safeInvokeTauri<T>(cmd: string, args?: Record<string, any>): Promise<T | null> {
  try {
    if (hasTauriRuntime()) {
      return await invoke<T>(cmd, args);
    }
  } catch (e: any) {
    console.warn(`[MCPClientManager] Tauri invoke('${cmd}') failed:`, e);
  }
  return null;
}

async function invokeTauriChecked<T>(cmd: string, args?: Record<string, any>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  if (!hasTauriRuntime()) {
    return { ok: false, error: 'Tauri desktop runtime is not active.' };
  }
  try {
    const data = await invoke<T>(cmd, args);
    return { ok: true, data };
  } catch (e: any) {
    const msg = e?.message || (typeof e === 'string' ? e : JSON.stringify(e));
    console.warn(`[MCPClientManager] Tauri invoke('${cmd}') failed:`, msg);
    return { ok: false, error: msg || `Tauri invoke('${cmd}') failed.` };
  }
}

export function normalizeServerToolArgs(
  serverName: string,
  toolName: string,
  rawArgs: Record<string, any> = {}
): Record<string, any> {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
  if ((serverName === 'knowledge' || !serverName) && toolName === 'search_datasheet') {
    const pn = typeof args.part_number === 'string' ? args.part_number.trim() : '';
    const q = typeof args.query === 'string' ? args.query.trim() : '';
    if (!pn && q) args.part_number = q;
    if (!q && pn) args.query = pn;
  }
  if ((serverName === 'arc-mcad' || !serverName) && toolName === 'mcad_measure') {
    if (args.point_a === undefined && Array.isArray(args.p1)) args.point_a = args.p1;
    if (args.point_b === undefined && Array.isArray(args.p2)) args.point_b = args.p2;
  }
  return args;
}

/**
 * Formats an official MCP `tools/call` result (`{ content: [...], isError }`) into
 * ARC IDE's normalized output, preserving multi-part text, resource blocks, and
 * converting MCP `type: "image"` blocks into `__arc_tool_image__` / `__arc_tool_images__`
 * so `BYOKProviderManager.extractToolImagePayload()` forwards vision attachments to LLMs.
 */
export function formatMcpCallResult(res: any): { content: any; isError: boolean } {
  if (!res) {
    return { content: 'Error: Empty response from MCP server.', isError: true };
  }

  const isErr = Boolean(res.isError);

  if (Array.isArray(res.content)) {
    const textParts: string[] = [];
    const imageItems: Array<{ mimeType: string; dataUrl: string }> = [];

    for (const part of res.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'text' && part.text !== undefined) {
        textParts.push(String(part.text));
      } else if (part.type === 'image' && part.data) {
        const mimeType = String(part.mimeType || 'image/jpeg');
        const rawData = String(part.data);
        const dataUrl = rawData.startsWith('data:') ? rawData : `data:${mimeType};base64,${rawData}`;
        imageItems.push({ mimeType, dataUrl });
      } else if (part.type === 'resource' && part.resource) {
        const uri = part.resource.uri || '';
        const txt = part.resource.text || '';
        if (txt) {
          textParts.push(uri ? `[Resource: ${uri}]\n${txt}` : String(txt));
        }
      }
    }

    const combinedText = textParts.join('\n\n');
    const cappedText = combinedText
      ? truncateMiddleText(combinedText, 100000, 'MCP RESPONSE').text
      : '';

    if (imageItems.length > 0) {
      let baseObj: Record<string, any> = { status: isErr ? 'error' : 'success' };
      if (cappedText) {
        try {
          const parsed = JSON.parse(cappedText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            baseObj = { ...parsed };
          } else {
            baseObj.text = cappedText;
          }
        } catch {
          baseObj.text = cappedText;
        }
      }
      baseObj.__arc_tool_image__ = imageItems[0];
      if (imageItems.length > 1) {
        baseObj.__arc_tool_images__ = imageItems;
      }
      return { content: JSON.stringify(baseObj, null, 2), isError: isErr };
    }

    if (textParts.length > 0) {
      return {
        content: cappedText,
        isError: isErr || isExplicitToolErrorText(cappedText),
      };
    }
  }

  const rawContent = res?.content ?? res;
  if (typeof rawContent === 'string') {
    const capped = truncateMiddleText(rawContent, 100000, 'MCP RESPONSE').text;
    return { content: capped, isError: isErr || isExplicitToolErrorText(capped) };
  }
  return { content: rawContent, isError: isErr };
}

export class MCPClientManager {
  private static instance: MCPClientManager | null = null;
  private runningServers: Set<string> = new Set();
  private cachedToolsByServer: Map<string, MCPToolDefinition[]> = new Map();
  private lastStartErrors: Map<string, string> = new Map();
  private startPromises: Map<string, Promise<boolean>> = new Map();

  private constructor() {
    this.seedBuiltinCatalogCache();
  }

  static getInstance(): MCPClientManager {
    if (!MCPClientManager.instance) {
      MCPClientManager.instance = new MCPClientManager();
    }
    return MCPClientManager.instance;
  }

  private seedBuiltinCatalogCache(): void {
    for (const [srv, defs] of Object.entries(BUILTIN_SERVER_CATALOGS)) {
      const mapped = defs.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.parameters || { type: 'object', properties: {} },
      }));
      this.cachedToolsByServer.set(srv, mapped);
      registerToolSchemas(mapped);
    }
  }

  private registerDiscoveredSchemas(serverName: string, tools: MCPToolDefinition[]): void {
    // Keep canonical dual-target (embedded + external) schemas for arc-browser so strict
    // external-only browse.exe v0.1.5 schemas (e.g. additionalProperties:false) never break embedded calls.
    if (serverName === 'arc-browser') {
      const canonical = AUTHENTIC_BROWSER_TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.parameters || { type: 'object', properties: {} },
      }));
      this.cachedToolsByServer.set(serverName, canonical);
      registerToolSchemas(canonical);
      return;
    }
    this.cachedToolsByServer.set(serverName, tools);
    registerToolSchemas(tools);
  }

  async loadConfig(): Promise<MCPConfigFile> {
    try {
      const { toolDirectoryService } = await import('../tools/toolDirectoryService');
      return await toolDirectoryService.loadMCPConfig();
    } catch {
      const home =
        typeof process !== 'undefined'
          ? process.env?.USERPROFILE || process.env?.HOME || '/tmp'
          : '/tmp';
      const configPath = `${home}/.arc/mcp.json`.replace(/\\/g, '/');
      if (await localADK.fileExists(configPath)) {
        try {
          const content = await localADK.readFile(configPath);
          return JSON.parse(content);
        } catch (err) {
          console.warn('[MCPClientManager] Failed parsing ~/.arc/mcp.json:', err);
        }
      }
    }
    return { mcpServers: {} };
  }

  async ensureServerRunning(serverName: string): Promise<boolean> {
    serverName = normalizeMcpServerName(serverName);
    if (this.runningServers.has(serverName)) {
      return true;
    }
    const existingStart = this.startPromises.get(serverName);
    if (existingStart) {
      return await existingStart;
    }
    const startTask = this._ensureServerRunningImpl(serverName).finally(() => {
      if (this.startPromises.get(serverName) === startTask) {
        this.startPromises.delete(serverName);
      }
    });
    this.startPromises.set(serverName, startTask);
    return await startTask;
  }

  private async _ensureServerRunningImpl(serverName: string): Promise<boolean> {
    if (this.runningServers.has(serverName)) {
      return true;
    }

    let preparedKicadSpec: { command: string; args: string[]; env: Record<string, string> } | null = null;
    if (serverName === 'kicad') {
      const prep = await invokeTauriChecked<{ command: string; args: string[]; env: Record<string, string> }>(
        'ecad_prepare_kicad_mcp_env'
      );
      if (prep.ok && prep.data?.command) {
        preparedKicadSpec = prep.data;
      } else if (!prep.ok && prep.error) {
        this.lastStartErrors.set(serverName, prep.error);
      }
    }

    const config = await this.loadConfig();
    let serverCfg = config.mcpServers?.[serverName];
    if (!serverCfg && serverName === 'kicad' && preparedKicadSpec) {
      serverCfg = {
        type: 'stdio',
        command: preparedKicadSpec.command,
        args: preparedKicadSpec.args || [],
        env: preparedKicadSpec.env || {},
        enabled: true,
        description: 'ARC IDE native KiCad MCP server',
      };
    }
    if (!serverCfg || serverCfg.enabled === false) {
      return false;
    }
    if (serverName === 'kicad' && preparedKicadSpec) {
      serverCfg = {
        ...serverCfg,
        command: serverCfg.command || preparedKicadSpec.command,
        args: Array.isArray(serverCfg.args) ? serverCfg.args : (preparedKicadSpec.args || []),
        env: { ...(preparedKicadSpec.env || {}), ...(serverCfg.env || {}) },
      };
    }

    const isHttp =
      serverCfg.type === 'http' ||
      serverCfg.type === 'sse' ||
      (Boolean(serverCfg.url) && !serverCfg.command);

    const outcome = isHttp
      ? await invokeTauriChecked<MCPToolDefinition[]>('mcp_start_http_server', {
          name: serverName,
          url: serverCfg.url || '',
          headers: serverCfg.headers || null,
        })
      : await invokeTauriChecked<MCPToolDefinition[]>('mcp_start_server', {
          name: serverName,
          command: serverCfg.command || '',
          args: serverCfg.args || [],
          env: serverCfg.env || null,
        });

    if (outcome.ok) {
      const tools = outcome.data;
      this.lastStartErrors.delete(serverName);
      this.runningServers.add(serverName);
      this.registerDiscoveredSchemas(serverName, tools);
      try {
        const { toolDirectoryService } = await import('../tools/toolDirectoryService');
        const toSync = this.cachedToolsByServer.get(serverName) || tools;
        await toolDirectoryService.syncMCPServerTools(serverName, toSync, serverCfg.description);
      } catch (err) {
        console.warn(`[MCPClientManager] Failed syncing discovered tools for '${serverName}':`, err);
      }
      return true;
    }
    this.lastStartErrors.set(serverName, (outcome as { error?: string }).error || "Unknown server startup error");
    return false;
  }

  /**
   * Lists tools from an MCP server via standard `tools/list` protocol (with catalog fallback in headless tests).
   */
  async listTools(serverName: string): Promise<MCPToolDefinition[]> {
    const normalized = normalizeMcpServerName(serverName);
    if (hasTauriRuntime()) {
      await this.ensureServerRunning(normalized);
      const liveTools = await safeInvokeTauri<MCPToolDefinition[]>('mcp_list_tools', {
        serverName: normalized,
      });
      if (Array.isArray(liveTools) && liveTools.length > 0) {
        this.registerDiscoveredSchemas(normalized, liveTools);
        return this.cachedToolsByServer.get(normalized) || liveTools;
      }
    }

    const cached = this.cachedToolsByServer.get(normalized);
    if (cached && cached.length > 0) {
      return cached;
    }

    const builtin = BUILTIN_SERVER_CATALOGS[normalized];
    if (builtin) {
      return builtin.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.parameters || { type: 'object', properties: {} },
      }));
    }

    return [];
  }

  async refreshTools(serverName: string): Promise<MCPToolDefinition[]> {
    const normalized = normalizeMcpServerName(serverName);
    const fresh = await safeInvokeTauri<MCPToolDefinition[]>('mcp_refresh_tools', {
      serverName: normalized,
    });
    if (Array.isArray(fresh) && fresh.length > 0) {
      this.registerDiscoveredSchemas(normalized, fresh);
      try {
        const { toolDirectoryService } = await import('../tools/toolDirectoryService');
        await toolDirectoryService.syncMCPServerTools(normalized, fresh);
      } catch (err) {
        console.warn(`[MCPClientManager] Failed syncing refreshed tools for '${normalized}':`, err);
      }
      return fresh;
    }
    return this.listTools(normalized);
  }

  findServerForTool(toolName: string): string | null {
    for (const [srv, list] of this.cachedToolsByServer.entries()) {
      if (list.some((t) => t.name === toolName)) {
        return srv;
      }
    }
    return null;
  }

  /**
   * Executes a tool on an MCP server via `tools/call` (or live IDE bridge when operating in-window DOM/WebView planes).
   */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, any> = {},
    options?: { bypassInProcessRedirect?: boolean; directBrowseRpc?: boolean }
  ): Promise<{ content: any; isError: boolean }> {
    serverName = normalizeMcpServerName(serverName);
    const cleanTool = toolName
      .replace(/^mcp:[^:]+:/, '')
      .replace(/^mcp__[^_]+__/, '');
    const normalizedArgs = normalizeServerToolArgs(serverName, cleanTool, args);

    if (serverName === 'arc-browser' && options?.directBrowseRpc) {
      const started = await this.ensureServerRunning(serverName);
      if (started || this.runningServers.has(serverName)) {
        const callRes = await invokeTauriChecked<any>('mcp_call_tool', {
          serverName,
          toolName: cleanTool,
          arguments: normalizedArgs,
        });
        if (callRes.ok && callRes.data) {
          return formatMcpCallResult(callRes.data);
        }
        const msg = callRes.ok ? 'Empty response from arc-browser RPC' : ((callRes as { error?: string }).error || 'Unknown arc-browser RPC error');
        if (msg.includes('not running') || msg.includes('closed') || msg.includes('Failed')) {
          this.runningServers.delete(serverName);
        }
        return { content: `Error: ${msg}`, isError: true };
      }
      const startErr = this.lastStartErrors.get(serverName);
      return {
        content: `Error: MCP server 'arc-browser' could not be started${startErr ? `: ${startErr}` : ' (check browse.exe in ~/.arc/mcp.json).'}` ,
        isError: true,
      };
    }

    // Validate arguments against discovered/registered MCP tool schema before invocation
    const cachedSchema = this.cachedToolsByServer
      .get(serverName)
      ?.find((t) => t.name === cleanTool)?.inputSchema;
    const validation = validateToolArgs(cleanTool, normalizedArgs, cachedSchema);
    if (!validation.valid) {
      return { content: `Error: ${validation.error}`, isError: true };
    }
    const validatedArgs = validation.data;

    if (serverName === 'knowledge' && cleanTool === 'knowledge_web_search') {
      try {
        const { searchWeb, fetchWeb } = await import('../web/webClient');
        const result = validatedArgs.action === 'read_url' || validatedArgs.url
          ? await fetchWeb(validatedArgs.url || validatedArgs.query, validatedArgs.maxLength ?? validatedArgs.max_length)
          : await searchWeb(validatedArgs.query, validatedArgs.maxResults ?? validatedArgs.max_results);
        return { content: JSON.stringify(result), isError: false };
      } catch (error) {
        return { content: `Error: Web retrieval failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    }

    // 1. If Tauri native MCP process is available and server can be started over stdio/HTTP:
    if (hasTauriRuntime()) {
      // Live in-window DOM / embedded WebView planes (`arc-ui-navigation` and `arc-browser` embedded mode)
      // require direct access to the renderer's DOM / WebView2 events when running inside the IDE window.
      if (!options?.bypassInProcessRedirect) {
        if (serverName === 'arc-ui-navigation') {
          const { handleMcpUiNavTool } = await import('../tools/executor/mcp/mcpUiNavTools');
          const out = await handleMcpUiNavTool(cleanTool, validatedArgs);
          return { content: out, isError: isExplicitToolErrorText(out) };
        }
        if (serverName === 'arc-browser') {
          const { handleMcpBrowserTool } = await import('../tools/executor/mcp/mcpBrowserTools');
          const out = await handleMcpBrowserTool(cleanTool, validatedArgs);
          return { content: out, isError: isExplicitToolErrorText(out) };
        }
      }

      const started = await this.ensureServerRunning(serverName);
      if (started || this.runningServers.has(serverName)) {
        try {
          const res = await safeInvokeTauri<any>('mcp_call_tool', {
            serverName,
            toolName: cleanTool,
            arguments: validatedArgs,
          });
          if (res) {
            return formatMcpCallResult(res);
          }
          this.runningServers.delete(serverName);
        } catch (err: any) {
          const msg = err?.message || String(err);
          if (msg.includes('not running') || msg.includes('closed') || msg.includes('Failed')) {
            this.runningServers.delete(serverName);
          }
          return { content: `Error: ${msg}`, isError: true };
        }
      }
    }

    // 2. Fallback for in-window / headless test environments when Tauri Rust IPC is not active
    if (!options?.bypassInProcessRedirect) {
      const { executeTool } = await import('../tool_executor');
      if (
        serverName === 'arc-ui-navigation' ||
        serverName === 'arc-mcad' ||
        serverName === 'arc-browser' ||
        serverName === 'media' ||
        serverName === 'knowledge'
      ) {
        const result = await executeTool(cleanTool, validatedArgs);
        return { content: result, isError: isExplicitToolErrorText(result) };
      }
    }

    const startErr = this.lastStartErrors.get(serverName);
    return {
      content: startErr
        ? `Error: MCP server '${serverName}' failed to start: ${startErr}`
        : `Error: MCP server '${serverName}' is not configured or disabled in ~/.arc/mcp.json.`,
      isError: true,
    };
  }

  async stopServer(serverName: string): Promise<void> {
    serverName = normalizeMcpServerName(serverName);
    await safeInvokeTauri('mcp_stop_server', { serverName });
    this.runningServers.delete(serverName);
  }

  async stopAll(): Promise<void> {
    for (const name of this.runningServers) {
      await safeInvokeTauri('mcp_stop_server', { serverName: name });
    }
    this.runningServers.clear();
  }

  async getServerHealth(serverName?: string): Promise<any[]> {
    return (
      (await safeInvokeTauri<any[]>('mcp_get_server_health', {
        serverName: serverName || null,
      })) || []
    );
  }

  async restartServer(serverName: string): Promise<MCPToolDefinition[]> {
    serverName = normalizeMcpServerName(serverName);
    this.runningServers.delete(serverName);
    if (serverName === 'kicad') {
      await safeInvokeTauri('ecad_prepare_kicad_mcp_env');
    }
    const tools = await safeInvokeTauri<MCPToolDefinition[]>('mcp_restart_server', { serverName });
    if (tools) {
      this.lastStartErrors.delete(serverName);
      this.runningServers.add(serverName);
      this.registerDiscoveredSchemas(serverName, tools);
      try {
        const { toolDirectoryService } = await import('../tools/toolDirectoryService');
        await toolDirectoryService.syncMCPServerTools(serverName, tools);
      } catch (err) {
        console.warn(`[MCPClientManager] Failed syncing restarted server '${serverName}':`, err);
      }
      return tools;
    }
    return [];
  }
}

export const mcpClientManager = MCPClientManager.getInstance();
