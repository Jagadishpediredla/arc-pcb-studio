import { CANONICAL_MCP_SERVER_NAMES, isCanonicalMcpServerName, normalizeMcpServerName } from '../../mcp/mcpServerNames';
import { CANONICAL_SPECIALIST_NAMESPACES } from '../../agents/canonicalAgentNames';
import { ToolName, ToolCategory } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { invoke } from '@tauri-apps/api/core';

async function safeInvokeTauri<T>(cmd: string, args?: Record<string, any>): Promise<T> {
    const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
    if (!hasTauri) {
        throw new Error(`MCP bridge requires active Tauri desktop runtime (not available in headless/web mode)`);
    }
    return await invoke<T>(cmd, args);
}

// Define the shape of an MCP Tool coming from the backend
interface MCPToolDef {
    name: string;
    description: string;
    inputSchema: any;
}

interface RegisteredMCPServerMeta {
    name: string;
    description: string;
    command: string;
    args: string[];
}

const registeredMCPServers = new Map<string, RegisteredMCPServerMeta>();
const mcpToolOwnerMap = new Map<string, string>(); // toolName -> serverName

export function getRegisteredMCPServersSummary(): RegisteredMCPServerMeta[] {
    return Array.from(registeredMCPServers.values());
}

/**
 * Attempts to execute an external MCP server tool directly by its tool name
 * (supports "mcp__<server>__<tool>", "<server>:<tool>", or direct "<tool_name>").
 */
export async function tryInvokeExternalMCPToolByName(rawToolName: string, args: any): Promise<string | null> {
    let serverName = '';
    let toolName = rawToolName.trim();

    if (toolName.startsWith('mcp__')) {
        const parts = toolName.slice(5).split('__');
        if (parts.length >= 2) {
            serverName = parts[0];
            toolName = parts.slice(1).join('__');
        }
    } else if (toolName.includes(':')) {
        const idx = toolName.indexOf(':');
        serverName = toolName.slice(0, idx).trim();
        toolName = toolName.slice(idx + 1).trim();
    } else if (mcpToolOwnerMap.has(toolName)) {
        serverName = mcpToolOwnerMap.get(toolName)!;
    } else {
        // Check registered MCP servers to see if any owns this tool
        for (const srv of registeredMCPServers.keys()) {
            try {
                const tools = await safeInvokeTauri<MCPToolDef[]>('list_mcp_tools', { serverName: srv }) || [];
                for (const t of tools) {
                    mcpToolOwnerMap.set(t.name, srv);
                }
                if (mcpToolOwnerMap.has(toolName)) {
                    serverName = mcpToolOwnerMap.get(toolName)!;
                    break;
                }
            } catch {
                // ignore
            }
        }
    }

    if (!serverName) {
        try {
            const { mcpClientManager } = await import('../../mcp/mcpClientManager');
            const matched = mcpClientManager.findServerForTool(toolName);
            if (matched) serverName = matched;
        } catch {
            // ignore
        }
    }

    if (!serverName) {
        return null;
    }

    const { mcpClientManager } = await import('../../mcp/mcpClientManager');
    try {
        const result = await mcpClientManager.callTool(serverName, toolName, args || {});
        if (!result.isError) {
            return typeof result.content === 'string'
                ? result.content
                : JSON.stringify(result.content, null, 2);
        }
    } catch {
        // Fallback to direct tool_executor for built-in bridges when Tauri stdio is unavailable
    }

    if (serverName === 'arc-debug' || serverName === 'hardware_debug' || serverName === 'media' || serverName === 'knowledge' || serverName === 'arc-mcad') {
        const { executeTool } = await import('../../tool_executor');
        const res = await executeTool(toolName, args || {});
        return typeof res === 'string' ? res : JSON.stringify(res, null, 2);
    }

    const result = await mcpClientManager.callTool(serverName, toolName, args || {});

    if (result.isError) {
        throw new Error(`MCP Tool Error (${serverName}/${toolName}): ${JSON.stringify(result.content)}`);
    }

    return typeof result.content === 'string'
        ? result.content
        : JSON.stringify(result.content, null, 2);
}

// =============================================================================
// ADD MCP SERVER (Register new external tools)
// =============================================================================
export class AddMCPServerTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.AddMCPServer;
    readonly description = 'Register a new external MCP server with a human-readable description (e.g. web-search, playwright, github, saleae-logic).';
    readonly category = ToolCategory.Task;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Registering GitHub MCP server'." },
            name: { type: 'string', description: 'Unique name for the server (e.g. "github", "web-search")' },
            description: { type: 'string', description: 'Short 1-line description of what this MCP server provides' },
            command: { type: 'string', description: 'Executable to run (e.g. "npx", "uvx", "python")' },
            args: {
                type: 'array',
                items: { type: 'string', description: 'Argument string' },
                description: 'Arguments for the command (e.g. ["-y", "@modelcontextprotocol/server-github"])'
            }
        },
        required: ['title', 'name', 'command', 'args']
    };

    async invoke(input: { title?: string, name: string, description?: string, command: string, args: string[] }): Promise<ToolResult> {
        try {
            await safeInvokeTauri('add_mcp_server', {
                name: input.name,
                command: input.command,
                args: input.args
            });
            registeredMCPServers.set(input.name, {
                name: input.name,
                description: input.description || `External MCP server (${input.command})`,
                command: input.command,
                args: input.args || [],
            });
            return { content: `Successfully registered MCP server '${input.name}' (${input.description || input.command}). Call search_specialist_tools(mcp_server='${input.name}') to inspect its tools.` };
        } catch (e: any) {
            return { content: `Failed to add server: ${e}`, isError: true };
        }
    }
}

// =============================================================================
// EXTERNAL TOOL RUN (Sub-Agent tools and MCP tools)
// =============================================================================
export class ExternalToolRunTool implements ICopilotTool<{}> {
    readonly toolName: ToolName = ToolName.ExternalToolRun;
    readonly description: string = 'Execute a connected MCP or sub-agent tool discovered via tool_search.';
    readonly category = ToolCategory.Task;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            tool_name: { type: 'string', description: 'Target tool name.' },
            server_name: { type: 'string', description: `Canonical MCP server (${CANONICAL_MCP_SERVER_NAMES.join(', ')}) or sub-agent namespace (${CANONICAL_SPECIALIST_NAMESPACES.join(', ')}).` },
            arguments: { type: 'object', description: 'Tool arguments object.' }
        },
        required: ['title', 'tool_name', 'arguments']
    };

    async invoke(input: { title?: string, server_name?: string, tool_name: string, arguments: any }): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const targetTool = input.tool_name || (input as any).tool;
            const serverName = (input.server_name || (input as any).server || (input as any).suite || '').trim();
            const toolArgs = input.arguments || (input as any).args || {};

            let fullTarget = targetTool;
            if (serverName && !targetTool.includes(':')) {
                const canonicalServer = normalizeMcpServerName(serverName);
                const lowerServer = serverName.toLowerCase();
                if (isCanonicalMcpServerName(canonicalServer)) {
                    fullTarget = `mcp:${canonicalServer}:${targetTool}`;
                } else if ((CANONICAL_SPECIALIST_NAMESPACES as readonly string[]).includes(lowerServer)) {
                    fullTarget = `sub_agent:${lowerServer}:${targetTool}`;
                } else {
                    fullTarget = `${serverName}:${targetTool}`;
                }
            }

            const res = await executeTool(fullTarget, toolArgs);
            return { content: typeof res === 'string' ? res : JSON.stringify(res, null, 2) };
        } catch (e: any) {
            return { content: `Failed to execute external tool: ${e?.message || e}`, isError: true };
        }
    }
}

export class UseMCPTool extends ExternalToolRunTool {
    override readonly toolName = ToolName.UseMCPTool;
    override readonly description = 'Execute an external tool from connected MCP servers or sub-agent suites (legacy alias for external_tool_run).';
}

// =============================================================================
// LIST MCP TOOLS (Supports listing all servers '*', filtering by query, or fetching 1 tool's inputSchema)
// =============================================================================
export class ListMCPToolsTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ListMCPTools;
    readonly description = 'List connected MCP servers and their tools, filter by keyword, or fetch a specific tool JSON inputSchema.';
    readonly category = ToolCategory.Task;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Listing connected MCP tools'." },
            server_name: { type: 'string', description: 'Server name to inspect, or "*" / "ALL" to list all connected MCP servers and their descriptions' },
            query: { type: 'string', description: 'Optional keyword filter to match tool names or descriptions' },
            tool_name: { type: 'string', description: 'Optional exact tool name to retrieve its full JSON inputSchema' }
        },
        required: ['title', 'server_name']
    };

    async invoke(input: { server_name: string, query?: string, tool_name?: string }): Promise<ToolResult> {
        try {
            const serverName = (input.server_name || '*').trim();
            const query = (input.query || '').trim().toLowerCase();
            const targetTool = (input.tool_name || '').trim();

            // 1. List all configured + session-registered MCP servers and live health if server_name is "*" or "ALL"
            if (serverName === '*' || serverName.toUpperCase() === 'ALL') {
                const { mcpClientManager } = await import('../../mcp/mcpClientManager');
                const mergedServers = new Map<string, { name: string; description: string; enabled: boolean; transport: string }>();

                for (const srv of registeredMCPServers.values()) {
                    mergedServers.set(srv.name, {
                        name: srv.name,
                        description: srv.description || `External MCP server (${srv.command})`,
                        enabled: true,
                        transport: `stdio (${srv.command})`,
                    });
                }

                try {
                    const cfg = await mcpClientManager.loadConfig();
                    for (const [name, sCfg] of Object.entries(cfg?.mcpServers || {})) {
                        if (!mergedServers.has(name)) {
                            const transport = sCfg?.url
                                ? `http (${sCfg.url})`
                                : `stdio (${sCfg?.command || 'unknown'})`;
                            mergedServers.set(name, {
                                name,
                                description: sCfg?.description || `Configured MCP server (${transport})`,
                                enabled: sCfg?.enabled !== false,
                                transport,
                            });
                        }
                    }
                } catch {}

                const healthList = await mcpClientManager.getServerHealth().catch(() => []);
                const healthByName = new Map<string, any>();
                for (const h of healthList) {
                    if (h?.name) healthByName.set(String(h.name), h);
                }

                const servers = Array.from(mergedServers.values());
                if (servers.length === 0) {
                    return { content: 'No external MCP servers are configured in `~/.arc/mcp.json` or registered in this session. Use `/mcp` or `add_mcp_server` to connect one.' };
                }

                const sections: string[] = [];
                for (const srv of servers) {
                    const health = healthByName.get(srv.name);
                    const stateBadge = !srv.enabled
                        ? 'DISABLED'
                        : health?.running
                        ? `RUNNING${health.pid ? ` (pid ${health.pid})` : ''}`
                        : 'CONFIGURED';

                    let tools: MCPToolDef[] = [];
                    try {
                        if (srv.enabled) {
                            tools = (await mcpClientManager.listTools(srv.name)) as any || [];
                            for (const t of tools) {
                                mcpToolOwnerMap.set(t.name, srv.name);
                            }
                        }
                    } catch {
                        tools = [];
                    }
                    const filtered = query
                        ? tools.filter(t => `${t.name} ${t.description}`.toLowerCase().includes(query))
                        : tools;
                    if (query && filtered.length === 0) continue;

                    const stderrNote = Array.isArray(health?.last_stderr) && health.last_stderr.length > 0
                        ? `\n  _Recent stderr_: ${health.last_stderr.slice(-2).join(' | ')}`
                        : '';
                    if (!query) {
                        const toolNames = filtered.map(t => t.name).join(', ');
                        sections.push(`- **\`${srv.name}\`** [${stateBadge}] — ${srv.description} (${filtered.length} tools)${stderrNote}\n  tools: ${toolNames || '(none loaded)'}`);
                    } else {
                        const toolBriefs = filtered.map(t => {
                            const desc = String(t.description || '').replace(/\s+/g, ' ').trim();
                            const shortDesc = desc.length > 160 ? `${desc.slice(0, 157)}...` : desc;
                            return `  - \`${t.name}\`: ${shortDesc}`;
                        }).join('\n');
                        sections.push(`### MCP Server: \`${srv.name}\` [${stateBadge}] — ${srv.description} (${filtered.length} tools)${stderrNote}\n${toolBriefs || '  (No tools loaded yet)'}`);
                    }
                }
                if (sections.length === 0) {
                    return { content: `No MCP tools matched query '${query}' across ${servers.length} servers.` };
                }
                const footer = !query
                    ? '\n\n_Use list_mcp_tools({ server_name: "<server>" }) or query="<keyword>" for tool descriptions._'
                    : '';
                return { content: `${sections.join('\n')}${footer}` };
            }

            // 2. Query a specific MCP server
            const { mcpClientManager } = await import('../../mcp/mcpClientManager');
            const tools = await mcpClientManager.listTools(serverName) as any || [];

            if (!tools || tools.length === 0) {
                return { content: `No tools found for MCP server '${serverName}'.` };
            }
            for (const t of tools) {
                mcpToolOwnerMap.set(t.name, serverName);
            }

            // 3. If a single tool's schema was requested (via get_specialist_tool_schema)
            if (targetTool) {
                const found = tools.find(t => t.name === targetTool);
                if (!found) {
                    return { content: `Tool '${targetTool}' not found on MCP server '${serverName}'. Available tools: ${tools.map(t => t.name).join(', ')}`, isError: true };
                }
                return {
                    content: JSON.stringify({
                        server_name: serverName,
                        tool_name: found.name,
                        description: found.description,
                        inputSchema: found.inputSchema
                    }, null, 2)
                };
            }

            // 4. Filter by optional keyword query and return brief list (without dumping heavy schemas)
            const filtered = query
                ? tools.filter(t => `${t.name} ${t.description}`.toLowerCase().includes(query))
                : tools;

            const srvMeta = registeredMCPServers.get(serverName);
            const heading = srvMeta ? `${serverName} (${srvMeta.description})` : serverName;
            const toolDescriptions = filtered.map(t => {
                const desc = String(t.description || '').replace(/\s+/g, ' ').trim();
                return `- **${t.name}**: ${desc.length > 220 ? `${desc.slice(0, 217)}...` : desc}`;
            }).join('\n');
            return { content: `### Available Tools on '${heading}' (${filtered.length}/${tools.length})\n\n${toolDescriptions}` };
        } catch (e: any) {
            return { content: `Failed to list tools: ${e}`, isError: true };
        }
    }
}
// =============================================================================
// AUTO-REGISTRATION
// =============================================================================
ToolRegistry.registerTool(new AddMCPServerTool());
ToolRegistry.registerTool(new ExternalToolRunTool());
ToolRegistry.registerTool(new ListMCPToolsTool());
