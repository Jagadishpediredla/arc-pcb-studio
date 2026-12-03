/**
 * ToolDirectoryService — Global Tools, MCP & Sub-Agent Storage Engine
 *
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE TOOLS & MCP SERVERS):
 * - Every MCP config (~/.arc/mcp.json) MUST be validated against `MCPConfigFileSchema` (Zod v4).
 * - Every newly added tool / MCP server tool MUST include a JSON Schema (`parameters` / `inputSchema`)
 *   so `ToolSchemaValidator` automatically enforces Zod runtime validation.
 *
 * Storage Root:
 *   Windows: %USERPROFILE%\.arc\
 *   POSIX:   ~/.arc/
 *
 * Layout:
 *   ~/.arc/mcp.json               - Single global configuration for MCP servers
 *   ~/.arc/tools/registry.json    - Fast index mapping tool names to schemas
 *   ~/.arc/tools/sub_agents/      - Structured JSON schemas for sub-agent tools
 *   ~/.arc/tools/mcp/             - Cached JSON schemas for external MCP tools
 */

import { invoke } from '@tauri-apps/api/core';
import { normalizeMcpServerName } from '../mcp/mcpServerNames';
import { CANONICAL_AGENTS, CANONICAL_SPECIALIST_NAMESPACES } from '../agents/canonicalAgentNames';
import { SPECIALIST_TOOL_CATALOG } from '../agents/specialists/specialistToolCatalog';
import { PICO_LOAD_SKILL_TOOL, PICO_MODE_SWITCH_TOOL } from '../agents/specialists/pico/picoStageManager';
import { ALL_SCHEMATIC_TOOLS } from '../agents/specialists/pico/schematic/schematicTools';
import { localADK } from '../local_adk';
import { applyTitleToJsonSchema } from './toolTitleSchema';
import { MCPConfigFileSchema, MCPServerConfigSchema } from '../agents/core/ToolSchemaValidator';

export interface StoredToolDefinition {
    name: string;
    namespace: string; // e.g. "sub_agent:hardware_debug" or "mcp:github"
    description: string;
    parameters: {
        type: 'object';
        properties: Record<string, any>;
        required?: string[];
    };
    category?: string;
    sourcePath?: string;
}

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

export interface ToolSearchResult {
    name: string;
    namespace: string;
    description: string;
    parameters: any;
    invocationFormat: string;
}

// ── DEFAULT SEEDED SUB-AGENT TOOLS ──────────────────────────────────────────

import {
    AUTHENTIC_HARDWARE_DEBUG_TOOLS,
    AUTHENTIC_ECAD_TOOLS,
    AUTHENTIC_KNOWLEDGE_TOOLS,
    AUTHENTIC_MEDIA_TOOLS,
    AUTHENTIC_UI_NAVIGATION_TOOLS,
    AUTHENTIC_MCAD_TOOLS,
    AUTHENTIC_BROWSER_TOOLS
} from './subAgentToolDefinitions';

// The native KiCad protocol is exposed to agents through Pico's ECAD wrappers.
const HIDDEN_INTERNAL_MCP_SERVERS = new Set(['kicad']);

const SPECIALIST_DESCRIPTIONS = {
    SHOPPEE: CANONICAL_AGENTS.SHOPPEE.description,
    PICO: CANONICAL_AGENTS.PICO.description,
    OFFICE: CANONICAL_AGENTS.OFFICE.description,
} as const;

const DEFAULT_SUB_AGENT_SCHEMAS = Object.fromEntries(
    (Object.keys(SPECIALIST_TOOL_CATALOG) as Array<keyof typeof SPECIALIST_TOOL_CATALOG>).map(team => {
        const name = team.toLowerCase();
        const tools: StoredToolDefinition[] = SPECIALIST_TOOL_CATALOG[team].map(tool => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters as StoredToolDefinition['parameters'],
            namespace: `sub_agent:${name}`,
            category: tool.metadata?.category || team,
        }));
        return [name, { description: SPECIALIST_DESCRIPTIONS[team], tools }];
    })
);

const DEFAULT_MCP_SCHEMAS: Record<string, { description: string; tools: StoredToolDefinition[] }> = {
    'arc-browser': {
        description: 'Unified browser driver (OpenCode Browse): deterministic Playwright execute, compact snapshots with ref IDs, video recording, network capture, and 2FA handoffs',
        tools: AUTHENTIC_BROWSER_TOOLS
    },
    'arc-debug': {
        description: 'Silicon trace, register inspection, hardware probes, and crash dump analysis',
        tools: AUTHENTIC_HARDWARE_DEBUG_TOOLS.map(t => ({ ...t, namespace: 'mcp:arc-debug' }))
    },
    media: {
        description: 'Video forensics, scene detection, 9-frame contact sheet compositing, and ROI zooming',
        tools: AUTHENTIC_MEDIA_TOOLS
    },
    knowledge: {
        description: 'Datasheet extraction, ArcNet semantic lookup, and technical documentation search',
        tools: AUTHENTIC_KNOWLEDGE_TOOLS
    },
    'arc-ui-navigation': {
        description: 'Dynamic AI UI Navigation, Workspace Panes & Command Panel Orchestrator',
        tools: AUTHENTIC_UI_NAVIGATION_TOOLS
    },
    'arc-mcad': {
        description: 'Mechanical CAD (build123d / OpenCASCADE): 3D parametric enclosures, clearance analysis, cross-sections & STEP/GLB export',
        tools: AUTHENTIC_MCAD_TOOLS
    },
    'arc-pcb': {
        description: 'KiCad PCB Layout, Section/Spatial Analysis, Python Scripting & DFM Fabrication Server (pcbnew / kicad-cli / Rust)',
        tools: ['ecad_edit_pcb', 'ecad_run_drc', 'ecad_export', 'ecad_search_footprints']
            .map(name => AUTHENTIC_ECAD_TOOLS.find(t => t.name === name))
            .filter((t): t is ToolDefinition => Boolean(t))
            .map(t => ({
                ...t,
                namespace: 'mcp:arc-pcb',
                category: 'ARC-PCB'
            }))
    },
    'arc-3d': {
        description: 'KiCad 3D Visualization, MCAD & Visual Inspection Server',
        tools: ['ecad_visualize', 'snip_ui', 'ecad_mcp_call']
            .map(name => AUTHENTIC_ECAD_TOOLS.find(t => t.name === name))
            .filter((t): t is ToolDefinition => Boolean(t))
            .map(t => ({
                ...t,
                namespace: 'mcp:arc-3d',
                category: 'ARC-3D'
            }))
    },
    'arc-stages': {
        description: 'PICO High-Speed Schematic, Scripting & Progressive Stage Disclosure Server (KV-Cache Safe)',
        tools: [
            PICO_MODE_SWITCH_TOOL,
            PICO_LOAD_SKILL_TOOL,
            ...ALL_SCHEMATIC_TOOLS.slice().sort((a, b) => {
                const priority = [
                    'ecad_lookup_library',
                    'ecad_research_supporting_components',
                    'ecad_manage_layout',
                    'ecad_manage_component',
                    'ecad_nets',
                    'ecad_run_erc',
                    'ecad_snip_view',
                    'ecad_get_summary',
                ];
                const ia = priority.indexOf(a.name);
                const ib = priority.indexOf(b.name);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            }),
        ]
            .map(tool => ({
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters as StoredToolDefinition['parameters'],
                namespace: 'mcp:arc-stages',
                category: 'ARC-STAGES',
            })),
    },
};

export class ToolDirectoryService {
    private static instance: ToolDirectoryService;
    private homeDir = '';
    private initialized = false;
    private initializePromise: Promise<void> | null = null;
    private toolCache: StoredToolDefinition[] = [];

    private constructor() {
        this.toolCache = this.getBundledTools();
        // Warm up disk structure lazily in background without blocking execution
        if (typeof window !== 'undefined') {
            setTimeout(() => {
                void this.ensureInitialized().catch(() => {});
            }, 1000);
        }
    }

    private getBundledTools(): StoredToolDefinition[] {
        const tools: StoredToolDefinition[] = [];
        for (const [setName, defaultData] of Object.entries(DEFAULT_SUB_AGENT_SCHEMAS)) {
            for (const t of defaultData.tools) {
                tools.push({
                    ...t,
                    namespace: `sub_agent:${setName}`,
                    category: setName.toUpperCase(),
                });
            }
        }
        for (const [srvName, defaultData] of Object.entries(DEFAULT_MCP_SCHEMAS)) {
            for (const t of defaultData.tools) {
                tools.push({
                    ...t,
                    namespace: `mcp:${srvName}`,
                    category: srvName.toUpperCase(),
                });
            }
        }
        return tools;
    }

    public static getInstance(): ToolDirectoryService {
        if (!ToolDirectoryService.instance) {
            ToolDirectoryService.instance = new ToolDirectoryService();
        }
        return ToolDirectoryService.instance;
    }

    public async getHomeDir(): Promise<string> {
        if (this.homeDir) return this.homeDir;
        try {
            const h = await invoke<string>('get_home_dir');
            if (h) {
                this.homeDir = h.replace(/\\/g, '/').replace(/\/+$/, '');
                return this.homeDir;
            }
        } catch {}
        const envHome =
            typeof process !== 'undefined'
                ? process.env?.USERPROFILE || process.env?.HOME || ''
                : '';
        this.homeDir = envHome ? envHome.replace(/\\/g, '/').replace(/\/+$/, '') : '/tmp';
        return this.homeDir;
    }

    private async getDefaultMcpServers(arcDir: string): Promise<Record<string, MCPServerConfig>> {
        const mcpBinDir = `${arcDir}/mcp`;
        return {
            'arc-browser': {
                type: 'stdio',
                command: 'node',
                args: [`${mcpBinDir}/arc_browser_mcp.mjs`],
                enabled: true,
                description: 'Unified browser driver (OpenCode Browse): deterministic Playwright execute, compact snapshots with ref IDs, video recording, network capture, and 2FA handoffs'
            },
            'arc-debug': {
                type: 'stdio',
                command: 'python3',
                args: [`${mcpBinDir}/arc_debug_mcp.py`],
                enabled: true,
                description: 'Embedded Hardware Debugging & Silicon Trace: strategy locking, non-blocking Serial probe injection, probe-rs trace, crash dumps, and peripheral registers'
            },
            'arc-ui-navigation': {
                type: 'stdio',
                command: 'node',
                args: [`${mcpBinDir}/arc_ui_nav_mcp.mjs`],
                enabled: true,
                description: 'Dynamic AI UI Navigation, Workspace Panes, Automation & Silent Capture: search_ui, ui_action, and snip_ui'
            },
            media: {
                type: 'stdio',
                command: 'python3',
                args: [`${mcpBinDir}/arc_media_mcp.py`],
                enabled: true,
                description: 'Video forensics, scene detection, 9-frame contact sheet compositing, and ROI zooming'
            },
            knowledge: {
                type: 'stdio',
                command: 'node',
                args: [`${mcpBinDir}/arc_knowledge_mcp.mjs`],
                enabled: true,
                description: 'Datasheet extraction, ArcNet semantic lookup, and technical documentation search'
            },
            'arc-mcad': {
                type: 'stdio',
                command: await this.resolveMcadPythonCommand(),
                args: [`${mcpBinDir}/arc_mcad_mcp.py`],
                enabled: true,
                description: 'Mechanical CAD (build123d & OpenCASCADE): 3D parametric enclosures, DRC checks, clearance detection, cross-sections & manufacturing export'
            }
        };
    }

    private async resolveMcadPythonCommand(): Promise<string> {
        const isWin = typeof process !== 'undefined'
            ? process.platform === 'win32'
            : (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent));
        try {
            if (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)) {
                const { invoke } = await import('@tauri-apps/api/core');
                const status = await invoke<{ ready?: boolean; python_path?: string | null }>('mcad_get_runtime_status');
                if (status?.ready && status.python_path) {
                    return status.python_path;
                }
            }
        } catch {}
        try {
            const home = await this.getHomeDir();
            if (home && home !== '/') {
                const venvPy = isWin
                    ? `${home}/.arc/mcad_env/Scripts/python.exe`
                    : `${home}/.arc/mcad_env/bin/python`;
                if (typeof process !== 'undefined' && process.versions?.node) {
                    const fs = await import('fs');
                    if (fs.existsSync(venvPy)) return venvPy;
                }
            }
        } catch {}
        return isWin ? 'python' : 'python3';
    }

    public async getGlobalArcDir(): Promise<string> {
        const home = await this.getHomeDir();
        return `${home}/.arc`;
    }

    public async getMCPConfigPath(): Promise<string> {
        const arc = await this.getGlobalArcDir();
        return `${arc}/mcp.json`;
    }

    public async getToolsDir(): Promise<string> {
        const arc = await this.getGlobalArcDir();
        return `${arc}/tools`;
    }

    public async getSubAgentsDir(): Promise<string> {
        const tools = await this.getToolsDir();
        return `${tools}/sub_agents`;
    }

    public async getMCPToolsDir(): Promise<string> {
        const tools = await this.getToolsDir();
        return `${tools}/mcp`;
    }

    /**
     * Initializes ~/.arc/mcp.json and ~/.arc/tools directories with seeded defaults.
     */
    public async ensureInitialized(): Promise<void> {
        if (this.initialized) return;
        if (!this.initializePromise) {
            this.initializePromise = this.seedDirectories().finally(() => { this.initializePromise = null; });
        }
        return this.initializePromise;
    }

    private async seedDirectories(): Promise<void> {
        try {
            const arcDir = await this.getGlobalArcDir();
            const subAgentsDir = await this.getSubAgentsDir();
            const mcpToolsDir = await this.getMCPToolsDir();
            const mcpJsonPath = await this.getMCPConfigPath();

            // Ensure directory structures exist
            await localADK.createDirectory(arcDir).catch(() => {});
            await localADK.createDirectory(subAgentsDir).catch(() => {});
            await localADK.createDirectory(mcpToolsDir).catch(() => {});

            // Initialize mcp.json if missing with real stdio MCP server specifications (NEVER "arc-internal")
            const mcpExists = await localADK.fileExists(mcpJsonPath);
            if (!mcpExists) {
                const defaultMcp: MCPConfigFile = {
                    mcpServers: await this.getDefaultMcpServers(arcDir)
                };
                await localADK.saveFile(mcpJsonPath, JSON.stringify(defaultMcp, null, 2)).catch((err) => {
                    console.warn('[ToolDirectoryService] Failed writing ~/.arc/mcp.json:', err);
                });
            }

            // Seed sub-agent tools if missing or outdated
            for (const [setName, setData] of Object.entries(DEFAULT_SUB_AGENT_SCHEMAS)) {
                const filePath = `${subAgentsDir}/${setName}.json`;
                let shouldWrite = !(await localADK.fileExists(filePath).catch(() => false));
                if (!shouldWrite) {
                    try {
                        const existingContent = await localADK.readFile(filePath);
                        const existingJson = JSON.parse(existingContent);
                        if (JSON.stringify(existingJson.tools) !== JSON.stringify(setData.tools)) {
                            shouldWrite = true;
                        }
                    } catch {
                        shouldWrite = true;
                    }
                }
                if (shouldWrite) {
                    await localADK.saveFile(filePath, JSON.stringify(setData, null, 2)).catch(() => {});
                }
            }

            // Seed built-in MCP server schemas (hardware_debug, media, knowledge, arc-pcb, arc-3d) if missing or outdated
            for (const [srvName, srvData] of Object.entries(DEFAULT_MCP_SCHEMAS)) {
                const filePath = `${mcpToolsDir}/${srvName}.json`;
                let shouldWrite = !(await localADK.fileExists(filePath).catch(() => false));
                if (!shouldWrite) {
                    try {
                        const existingContent = await localADK.readFile(filePath);
                        const existingJson = JSON.parse(existingContent);
                        if (JSON.stringify(existingJson.tools) !== JSON.stringify(srvData.tools)) {
                            shouldWrite = true;
                        }
                    } catch {
                        shouldWrite = true;
                    }
                }
                if (shouldWrite) {
                    await localADK.saveFile(filePath, JSON.stringify({ server: srvName, description: srvData.description, tools: srvData.tools }, null, 2)).catch(() => {});
                }
            }

            this.initialized = true;
        } catch (err) {
            console.warn('[ToolDirectoryService] Initialization warning:', err);
        }
    }

    /**
     * Scans and loads all sub-agent and MCP tools into memory.
     */
    public getCachedTools(): StoredToolDefinition[] {
        return [...this.toolCache];
    }

    public async refreshIndex(): Promise<StoredToolDefinition[]> {
        const tools = this.getBundledTools();
        const mcpToolsDir = await this.getMCPToolsDir();

        // 3. Load user-configured external MCP tools from mcp.json & cached mcp/*.json
        const mcpConfig = await this.loadMCPConfig();

        for (const [serverName, serverCfg] of Object.entries(mcpConfig.mcpServers || {})) {
            if (serverCfg.enabled === false || normalizeMcpServerName(serverName) !== serverName ||
                Object.hasOwn(DEFAULT_MCP_SCHEMAS, serverName) || HIDDEN_INTERNAL_MCP_SERVERS.has(serverName)) continue;
            const mcpFilePath = `${mcpToolsDir}/${serverName}.json`;
            try {
                if (await localADK.fileExists(mcpFilePath)) {
                    const content = await localADK.readFile(mcpFilePath);
                    const parsed = JSON.parse(content);
                    if (Array.isArray(parsed.tools)) {
                        for (const t of parsed.tools) {
                            tools.push({
                                ...t,
                                namespace: `mcp:${serverName}`,
                                category: serverName,
                                sourcePath: mcpFilePath
                            });
                        }
                    }
                }
            } catch {}
        }

        this.toolCache = tools;

        // Save registry.json for fast external inspections
        try {
            const regPath = `${await this.getToolsDir()}/registry.json`;
            await localADK.saveFile(regPath, JSON.stringify(tools, null, 2)).catch(() => {});
        } catch {}

        return tools;
    }

    /**
     * Loads the global ~/.arc/mcp.json file.
     */
    public async loadMCPConfig(): Promise<MCPConfigFile> {
        const arcDir = await this.getGlobalArcDir();
        const mcpJsonPath = await this.getMCPConfigPath();
        const defaults = await this.getDefaultMcpServers(arcDir);
        let config: MCPConfigFile = { mcpServers: {} };
        try {
            if (await localADK.fileExists(mcpJsonPath)) {
                const content = await localADK.readFile(mcpJsonPath);
                const rawJson = JSON.parse(content);
                // Auto-migrate any legacy "arc-internal" or unbundled "build123d-mcp" entries to real stdio servers
                if (rawJson?.mcpServers && typeof rawJson.mcpServers === 'object') {
                    for (const [k, v] of Object.entries<any>(rawJson.mcpServers)) {
                        if (
                            v?.command === 'arc-internal' ||
                            (k === 'arc-mcad' && Array.isArray(v?.args) && v.args.includes('build123d-mcp'))
                        ) {
                            if (defaults[k]) {
                                rawJson.mcpServers[k] = defaults[k];
                            }
                        }
                    }
                }
                const parsed = MCPConfigFileSchema.safeParse(rawJson);
                if (parsed.success) {
                    config = parsed.data as MCPConfigFile;
                } else {
                    console.warn('[ToolDirectoryService] Invalid ~/.arc/mcp.json schema, salvaging valid entries:', parsed.error.issues);
                    if (rawJson?.mcpServers && typeof rawJson.mcpServers === 'object') {
                        for (const [k, v] of Object.entries<any>(rawJson.mcpServers)) {
                            const entryParsed = MCPServerConfigSchema.safeParse(v);
                            if (entryParsed.success) {
                                config.mcpServers[k] = entryParsed.data as MCPServerConfig;
                            }
                        }
                    }
                }
            }
        } catch (err) {
            console.warn('[ToolDirectoryService] Failed reading ~/.arc/mcp.json:', err);
        }

        if (!config.mcpServers) config.mcpServers = {};
        for (const [srvName, srvSpec] of Object.entries(defaults)) {
            if (!config.mcpServers[srvName]) {
                config.mcpServers[srvName] = srvSpec;
            }
        }

        return config;
    }

    /**
     * Saves an MCP server into ~/.arc/mcp.json and creates its schema placeholder.
     */
    public async addMCPServer(
        name: string,
        config: MCPServerConfig,
        tools: StoredToolDefinition[] = []
    ): Promise<void> {
        const validatedServer = MCPServerConfigSchema.safeParse(config);
        if (!validatedServer.success) {
            throw new Error(`Invalid MCP server configuration for '${name}': ${validatedServer.error.issues.map(i => i.message).join('; ')}`);
        }

        await this.ensureInitialized();
        const current = await this.loadMCPConfig();
        current.mcpServers = current.mcpServers || {};
        current.mcpServers[name] = validatedServer.data as MCPServerConfig;

        const mcpJsonPath = await this.getMCPConfigPath();
        await localADK.saveFile(mcpJsonPath, JSON.stringify(current, null, 2));

        if (tools.length > 0) {
            const mcpToolsDir = await this.getMCPToolsDir();
            const filePath = `${mcpToolsDir}/${name}.json`;
            await localADK.saveFile(filePath, JSON.stringify({ server: name, description: config.description || name, tools }, null, 2));
        }

        await this.refreshIndex();

        // Dispatch window event so chat can stage single-turn notification if needed
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-mcp-server-updated', {
                detail: { name, config, toolCount: tools.length }
            }));
        }
    }

    /**
     * Syncs dynamically discovered MCP server tools (`tools/list`) into `~/.arc/tools/mcp/<name>.json` and memory cache.
     */
    public async syncMCPServerTools(
        name: string,
        discoveredTools: Array<{ name: string; description?: string; inputSchema?: any }>,
        description?: string
    ): Promise<void> {
        if (Object.hasOwn(DEFAULT_MCP_SCHEMAS, name) || HIDDEN_INTERNAL_MCP_SERVERS.has(name)) {
            return;
        }
        await this.ensureInitialized();
        const normalized: StoredToolDefinition[] = [...new Map(discoveredTools.map(tool => [tool.name, tool])).values()].map((t) => ({
            name: t.name,
            namespace: `mcp:${name}`,
            description: t.description || '',
            parameters: t.inputSchema || { type: 'object', properties: {} },
            category: name.toUpperCase(),
        }));
        const mcpToolsDir = await this.getMCPToolsDir();
        const filePath = `${mcpToolsDir}/${name}.json`;
        await localADK
            .saveFile(filePath, JSON.stringify({ server: name, description: description || name, tools: normalized }, null, 2))
            .catch(() => {});
        await this.refreshIndex();
    }

    /**
     * Removes an MCP server from ~/.arc/mcp.json, stops its process, deletes cached schemas, and updates index.
     */
    public async removeMCPServer(name: string): Promise<void> {
        await this.ensureInitialized();
        const current = await this.loadMCPConfig();
        if (current.mcpServers && current.mcpServers[name]) {
            delete current.mcpServers[name];
            const mcpJsonPath = await this.getMCPConfigPath();
            await localADK.saveFile(mcpJsonPath, JSON.stringify(current, null, 2));

            try {
                const { mcpClientManager } = await import('../mcp/mcpClientManager');
                await mcpClientManager.stopServer(name);
            } catch {}

            try {
                const mcpToolsDir = await this.getMCPToolsDir();
                await localADK.deleteFile(`${mcpToolsDir}/${name}.json`).catch(() => {});
            } catch {}

            this.toolCache = this.toolCache.filter(t => t.namespace !== `mcp:${name}`);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-mcp-server-updated', { detail: { name, removed: true } }));
            }
        }
    }

    /**
     * Codex-Standard tool_search:
     * Matches query against tool names, descriptions, categories, and parameters.
     * Returns matching tools complete with JSON schema for 1-Turn execution!
     */
    public async searchTools(
        query: string,
        namespace?: string,
        limit: number = 8
    ): Promise<ToolSearchResult[]> {
        if (this.toolCache.length === 0) {
            this.toolCache = this.getBundledTools();
        }

        const parsedLimit = Number(limit);
        if (!isNaN(parsedLimit) && parsedLimit <= 0) {
            return [];
        }

        const cleanQuery = (query || '').trim().toLowerCase();
        const rawNamespace = (namespace || '').trim().toLowerCase();
        const cleanNs = rawNamespace.startsWith('mcp:')
            ? `mcp:${normalizeMcpServerName(rawNamespace.slice(4))}`
            : normalizeMcpServerName(rawNamespace);
        const queryTerms = cleanQuery.split(/\s+/).filter(Boolean);

        let candidates = this.toolCache.filter((t) => {
            if (t.namespace === 'sub_agent:circuit') return false;
            if (t.namespace.startsWith('mcp:') && HIDDEN_INTERNAL_MCP_SERVERS.has(t.namespace.slice(4))) {
                return false;
            }
            return true;
        });

        if (cleanNs) {
            candidates = candidates.filter(t => 
                t.namespace.toLowerCase().includes(cleanNs) || 
                (t.category && t.category.toLowerCase().includes(cleanNs))
            );
        }

        const scored: Array<{ tool: StoredToolDefinition; score: number }> = [];

        for (const tool of candidates) {
            let score = 0;
            let termScore = 0;
            const toolName = tool.name.toLowerCase();
            const toolDesc = (tool.description || '').toLowerCase();
            const toolCat = (tool.category || '').toLowerCase();
            const toolNs = tool.namespace.toLowerCase();
            const propKeys = Object.keys(tool.parameters?.properties || {}).join(' ').toLowerCase();

            if (cleanQuery) {
                if (toolName === cleanQuery) termScore += 100;
                else if (toolName.includes(cleanQuery)) termScore += 40;
                if (toolDesc.includes(cleanQuery)) termScore += 20;
                if (toolCat.includes(cleanQuery) || toolNs.includes(cleanQuery)) termScore += 30;
            }

            for (const term of queryTerms) {
                if (toolName.includes(term)) termScore += 15;
                if (toolDesc.includes(term)) termScore += 8;
                if (toolCat.includes(term) || toolNs.includes(term)) termScore += 12;
                if (propKeys.includes(term)) termScore += 5;
            }

            score += termScore;

            if (cleanNs && (toolCat.includes(cleanNs) || toolNs.includes(cleanNs))) {
                if (queryTerms.length === 0 || termScore > 0) {
                    score += 10;
                }
            }

            // Must match actual query terms when query is non-empty; namespace bonus only applies if terms matched or browsing
            if (queryTerms.length === 0 ? score > 0 : termScore > 0) {
                scored.push({ tool, score });
            }
        }

        scored.sort((a, b) => b.score - a.score);
        const maxResults = Math.min(Math.max(!isNaN(parsedLimit) ? parsedLimit : 8, 1), 20);
        const topMatches = scored.slice(0, maxResults).map(s => s.tool);

        return topMatches.map(t => {
            const isMcp = t.namespace.startsWith('mcp:');
            const serverName = isMcp ? t.namespace.slice(4) : (t.namespace.startsWith('sub_agent:') ? t.namespace.slice(10) : t.namespace);
            const invocationFormat = `external_tool_run(server_name="${serverName}", tool_name="${t.name}", arguments={...})`;

            return {
                name: t.name,
                namespace: t.namespace,
                description: t.description,
                parameters: applyTitleToJsonSchema(t.parameters, { toolName: t.name, requireTitle: true }) || t.parameters,
                invocationFormat
            };
        });
    }

    /**
     * Generates the CSV-compact <tools_information> block for Turn 1 prompt injection.
     * Ultra token-efficient (~80-120 tokens total).
     */
    public async getToolsInformationBlock(): Promise<string> {
        await this.ensureInitialized();
        if (this.toolCache.length === 0) {
            await this.refreshIndex();
        }

        const lines: string[] = [
            '<tools_information>',
            '## Available Specialist & MCP Tools (On-Demand)',
            'Use the `tool_search` tool to inspect full parameters and schemas for any tool listed below before calling it.',
            '',
            '### Specialist Sub-Agents (Delegate via manage_subagents):'
        ];

        // 1. Primary Specialist Sub-Agents (shoppee, pico, office)
        const SPECIALIST_KEYS = CANONICAL_SPECIALIST_NAMESPACES;
        for (const setName of SPECIALIST_KEYS) {
            const meta = DEFAULT_SUB_AGENT_SCHEMAS[setName];
            if (!meta) continue;
            const setTools = this.toolCache.filter(t => t.namespace === `sub_agent:${setName}`);
            const displayed = setTools.slice(0, 4).map(t => t.name).join(', ');
            const remaining = setTools.length - 4;
            const extra = remaining > 0 ? `, ... +${remaining} more via tool_search` : '';
            lines.push(`- [SUB_AGENT] ${setName} (${setTools.length} tools): ${meta.description}`);
            lines.push(`  primary: ${displayed}${extra}`);
        }

        // 2. MCP servers and in-app gateways share the same index as tool_search.
        const mcpConfig = await this.loadMCPConfig();
        const serverNames = new Set(Object.keys(DEFAULT_MCP_SCHEMAS));
        for (const [name, config] of Object.entries(mcpConfig.mcpServers || {})) {
            if (normalizeMcpServerName(name) !== name || HIDDEN_INTERNAL_MCP_SERVERS.has(name)) continue;
            if (config.enabled === false) serverNames.delete(name);
            else serverNames.add(name);
        }
        lines.push('');
        lines.push(`### MCP Servers and In-App Gateways (${serverNames.size}):`);

        for (const srv of serverNames) {
            const srvCfg = mcpConfig.mcpServers[srv];
            const srvTools = this.toolCache.filter(t => t.namespace === `mcp:${srv}`);
            const srvDesc = srvCfg?.description || DEFAULT_MCP_SCHEMAS[srv]?.description || 'MCP Server';
            if (srvTools.length > 0) {
                const displayed = srvTools.slice(0, 6).map(t => t.name).join(', ');
                const remaining = srvTools.length - 6;
                const extra = remaining > 0 ? `, +${remaining} more via tool_search` : '';
                lines.push(`- [MCP] ${srv} (${srvTools.length} tools): ${srvDesc}`);
                lines.push(`  tools: ${displayed}${extra}`);
            } else {
                lines.push(`- [MCP] ${srv}: ${srvDesc}`);
                lines.push(`  query schemas on-demand via tool_search("${srv}")`);
            }
        }

        lines.push('</tools_information>');
        return lines.join('\n');
    }
}

export const toolDirectoryService = ToolDirectoryService.getInstance();
