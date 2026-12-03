/**
 * ToolBorrowingService — Dynamic Specialist Tool Search & Schema Borrowing Service
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Ported from: ArcCloud/internal/tools/specialist_borrow.go
 * 
 * Enables the primary ARC agent to discover, search, and borrow tool definitions
 * on-demand across Specialist Sub-Agents (SHOPPEE, PICO, OFFICE, KNOWLEDGE)
 * and MCP Servers (HARDWARE_DEBUG, IDE_UI_CONTROL, ARCNET_MEMORY, MCP)
 * without bloating top-level system prompts or context windows.
 */

import { ToolDefinition } from '../types';
import { SPECIALIST_TOOL_CATALOG, HARDWARE_DEBUG_TOOLS, KNOWLEDGE_TOOLS } from '../specialists/specialistToolCatalog';
import {
    AUTHENTIC_MCAD_TOOLS,
    AUTHENTIC_BROWSER_TOOLS,
    AUTHENTIC_UI_NAVIGATION_TOOLS,
    AUTHENTIC_MEDIA_TOOLS,
} from '../../tools/subAgentToolDefinitions';
import { mcpClientManager } from '../../mcp/mcpClientManager';

export interface ToolsetDefinition {
    id: string;
    heading: string;
    category: 'SUB_AGENT' | 'MCP_SERVER';
    description: string;
    tools: string[];
    referenceGuideHint?: string;
}

export interface ToolBrief {
    name: string;
    description: string;
    is_mutating: boolean;
    parallel_safe?: boolean;
}

export interface ToolsetSearchResult {
    toolset: string;
    heading: string;
    category: string;
    description: string;
    reference_guide_hint?: string;
    tool_count: number;
    tools: ToolBrief[];
}

export interface ToolLookupResult {
    tool_name: string;
    owner_type: string;
    toolset: string;
    heading: string;
    description: string;
    is_mutating: boolean;
    next_step: string;
}

export interface ToolSchemaResult {
    tool_name: string;
    owner_type: string;
    toolset: string;
    heading: string;
    description: string;
    is_mutating: boolean;
    execution_plane: string;
    input_schema: Record<string, any>;
    usage: string;
    reference_guide_hint?: string;
}

export interface SearchSpecialistToolsInput {
    specialist?: string;
    query?: string;
    tool_name?: string;
    mcp_server?: string;
}

export interface GetSpecialistToolSchemaInput {
    tool_name: string;
    specialist?: string;
}

export class ToolBorrowingService {
    private toolRegistry: Map<string, ToolDefinition> = new Map();
    private toolsetRegistry: Map<string, ToolsetDefinition> = new Map();
    private toolsetOrder: string[] = [];

    constructor() {
        this.initializeDefaultRegistries();
    }

    /**
     * Registers all standard specialist and MCP tools.
     */
    private initializeDefaultRegistries(): void {
        // 1. Register All Specialist Tools into Unified Tool Registry
        const allSpecialistTools: ToolDefinition[] = [
            ...SPECIALIST_TOOL_CATALOG.SHOPPEE,
            ...HARDWARE_DEBUG_TOOLS,
            ...SPECIALIST_TOOL_CATALOG.PICO,
            ...SPECIALIST_TOOL_CATALOG.OFFICE,
            ...KNOWLEDGE_TOOLS
        ];

        for (const tool of allSpecialistTools) {
            this.toolRegistry.set(tool.name, tool);
        }

        const builtinMcpDefs = [
            ...AUTHENTIC_MCAD_TOOLS,
            ...AUTHENTIC_BROWSER_TOOLS,
            ...AUTHENTIC_UI_NAVIGATION_TOOLS,
            ...AUTHENTIC_MEDIA_TOOLS,
        ];
        for (const def of builtinMcpDefs) {
            if (!this.toolRegistry.has(def.name)) {
                this.toolRegistry.set(def.name, {
                    name: def.name,
                    description: def.description,
                    parameters: def.parameters,
                    metadata: {
                        category: def.category || 'MCP',
                        mutating: true,
                        parallelSafe: false,
                    },
                });
            }
        }

        // Register synthetic MCP placeholders for core MCP sets if not already present
        const mcpExtraTools: ToolDefinition[] = [
            {
                name: 'ui_navigation_tree',
                description: 'Returns the full interactive UI navigation tree of ARC IDE.',
                parameters: { type: 'object', properties: {} },
                metadata: { category: 'IDE_UI_CONTROL', mutating: false, parallelSafe: true }
            },
            {
                name: 'ui_navigate',
                description: 'Navigates ARC IDE to a target pane, editor, or tool modal.',
                parameters: { type: 'object', required: ['target'], properties: { target: { type: 'string' } } },
                metadata: { category: 'IDE_UI_CONTROL', mutating: false, parallelSafe: true }
            },
            {
                name: 'update_control_panel',
                description: 'Updates telemetry indicators on the Autonomous Control Panel.',
                parameters: { type: 'object', properties: { status: { type: 'string' } } },
                metadata: { category: 'IDE_UI_CONTROL', mutating: true, parallelSafe: false }
            },
            {
                name: 'voice_output',
                description: 'Speaks a speech synthesized audio announcement using local Phonon 31M TTS.',
                parameters: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
                metadata: { category: 'IDE_UI_CONTROL', mutating: false, parallelSafe: true }
            },
            {
                name: 'arcnet_query',
                description: 'Search semantic graph of engineering learnings and solution patterns.',
                parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: false, parallelSafe: true }
            },
            {
                name: 'arcnet_learn',
                description: 'Stores a new verified solution, finding, or troubleshooting outcome into ArcNet.',
                parameters: { type: 'object', required: ['title', 'content'], properties: { title: { type: 'string' }, content: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: true, parallelSafe: false }
            },
            {
                name: 'arcnet_link',
                description: 'Creates a relational edge between two ArcNet entities.',
                parameters: { type: 'object', required: ['source_id', 'target_id'], properties: { source_id: { type: 'string' }, target_id: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: true, parallelSafe: false }
            },
            {
                name: 'search_memories',
                description: 'Searches local vector memory store for past interaction contexts.',
                parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: false, parallelSafe: true }
            },
            {
                name: 'save_knowledge_item',
                description: 'Saves an explicit knowledge artifact into the permanent knowledge base.',
                parameters: { type: 'object', required: ['key', 'value'], properties: { key: { type: 'string' }, value: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: true, parallelSafe: false }
            },
            {
                name: 'search_knowledge_items',
                description: 'Searches saved knowledge items by keyword or key prefix.',
                parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
                metadata: { category: 'ARCNET_MEMORY', mutating: false, parallelSafe: true }
            },
            {
                name: 'list_mcp_tools',
                description: 'Dynamically lists tools exposed by an external Model Context Protocol server.',
                parameters: { type: 'object', required: ['server_name'], properties: { server_name: { type: 'string' } } },
                metadata: { category: 'MCP', mutating: false, parallelSafe: true }
            },
            {
                name: 'external_tool_run',
                description: 'Executes external tools exposed by sub-agents or connected MCP servers.',
                parameters: { type: 'object', required: ['tool_name', 'arguments'], properties: { server_name: { type: 'string' }, tool_name: { type: 'string' }, arguments: { type: 'object' } } },
                metadata: { category: 'MCP', mutating: true, parallelSafe: false }
            },
            {
                name: 'add_mcp_server',
                description: 'Registers a new external MCP server gateway endpoint.',
                parameters: { type: 'object', required: ['server_name', 'endpoint'], properties: { server_name: { type: 'string' }, endpoint: { type: 'string' } } },
                metadata: { category: 'MCP', mutating: true, parallelSafe: false }
            }
        ];

        for (const tool of mcpExtraTools) {
            if (!this.toolRegistry.has(tool.name)) {
                this.toolRegistry.set(tool.name, tool);
            }
        }

        // 2. Register Built-in Specialist Toolsets
        this.registerToolset({
            id: 'SHOPPEE',
            heading: 'Shoppee Agent (SHOPPEE)',
            category: 'SUB_AGENT',
            description: 'Component discovery, price comparison, BOM extraction, inventory management, and cart operations.',
            tools: SPECIALIST_TOOL_CATALOG.SHOPPEE.map((t) => t.name)
        });

        this.registerToolset({
            id: 'HARDWARE_DEBUG',
            heading: 'Hardware Debug & Silicon Trace MCP Server (HARDWARE_DEBUG)',
            category: 'MCP_SERVER',
            description: 'Embedded hardware debugging, strategy-locking (basic vs pro), sketch probe injection, and probe-rs silicon trace.',
            referenceGuideHint: "Load the Hardware Debug Cloud Reference Guide via manage_context(action='load', doc='hardware_debug') before using these 6 Probe & Silicon Trace tools.",
            tools: HARDWARE_DEBUG_TOOLS.map((t) => t.name)
        });

        this.registerToolset({
            id: 'PICO',
            heading: 'Pico (PICO)',
            category: 'SUB_AGENT',
            description: '15 dedicated KiCad ECAD tools: symbol/footprint search, native schematic AST editing, pcbnew PCB authoring, official kicad-cli ERC/DRC & SVG/GLB/Gerber exports, and arc-kicad-mcp passthrough.',
            tools: SPECIALIST_TOOL_CATALOG.PICO.map((t) => t.name)
        });

        this.registerToolset({
            id: 'OFFICE',
            heading: 'Office Agent (OFFICE)',
            category: 'SUB_AGENT',
            description: 'Full-suite document automation across Word Docs, Excel Sheets, PowerPoint Slides, and PDF editing.',
            tools: SPECIALIST_TOOL_CATALOG.OFFICE.map((t) => t.name)
        });

        // Register Office sub-categories for fine-grained search
        const docsTools = SPECIALIST_TOOL_CATALOG.OFFICE.filter((t) => t.metadata?.category === 'OFFICE_DOCS').map((t) => t.name);
        const sheetsTools = SPECIALIST_TOOL_CATALOG.OFFICE.filter((t) => t.metadata?.category === 'OFFICE_SHEETS').map((t) => t.name);
        const slidesTools = SPECIALIST_TOOL_CATALOG.OFFICE.filter((t) => t.metadata?.category === 'OFFICE_SLIDES').map((t) => t.name);
        const pdfTools = SPECIALIST_TOOL_CATALOG.OFFICE.filter((t) => t.metadata?.category === 'OFFICE_PDF').map((t) => t.name);

        this.registerToolset({
            id: 'OFFICE_DOCS',
            heading: 'GenOffice Docs Automation (Word)',
            category: 'SUB_AGENT',
            description: 'Word document reading, HTML block insertion, paragraph formatting, and chart embedding.',
            tools: docsTools
        });

        this.registerToolset({
            id: 'OFFICE_SHEETS',
            heading: 'GenOffice Sheets Automation (Excel)',
            category: 'SUB_AGENT',
            description: 'Excel workbook cell reading, formatting inspection, domain guide loading, and batch operations DSL.',
            tools: sheetsTools
        });

        this.registerToolset({
            id: 'OFFICE_SLIDES',
            heading: 'GenOffice Slides Automation (PowerPoint)',
            category: 'SUB_AGENT',
            description: 'Presentation slide creation, shape placement, table styling, and slide script layout auditing.',
            tools: slidesTools
        });

        this.registerToolset({
            id: 'OFFICE_PDF',
            heading: 'GenOffice PDF Automation & Annotator',
            category: 'SUB_AGENT',
            description: 'PDF text extraction, keyword search, highlights, form field filling, and page rotation.',
            tools: pdfTools
        });

        this.registerToolset({
            id: 'KNOWLEDGE',
            heading: 'Technical Research, Datasheet & Semantic RAG MCP Server (KNOWLEDGE)',
            category: 'MCP_SERVER',
            description: 'Web search, shared technical documentation retrieval, and semantic knowledge graph queries via knowledge MCP server.',
            tools: KNOWLEDGE_TOOLS.map((t) => t.name)
        });

        // 3. Register MCP Server Toolsets
        this.registerToolset({
            id: 'IDE_UI_CONTROL',
            heading: 'IDE UI Control MCP Server (IDE_UI_CONTROL)',
            category: 'MCP_SERVER',
            description: 'Navigating ARC IDE UI tree, pushing control panel telemetry, interactive modals, and Phonon 31M TTS speech.',
            tools: ['ui_navigation_tree', 'ui_navigate', 'update_control_panel', 'voice_output']
        });

        this.registerToolset({
            id: 'ARCNET_MEMORY',
            heading: 'ArcNet Graph & Semantic Memory MCP Server (ARCNET_MEMORY)',
            category: 'MCP_SERVER',
            description: 'Querying, storing, and linking engineering findings in ArcNet graph and local memory index.',
            tools: ['arcnet_query', 'arcnet_learn', 'arcnet_link', 'search_memories', 'save_knowledge_item', 'search_knowledge_items']
        });

        this.registerToolset({
            id: 'ARC_UI_NAVIGATION',
            heading: 'ARC IDE UI Navigation & Silent Snip MCP Server (arc-ui-navigation)',
            category: 'MCP_SERVER',
            description: 'Live DOM discovery (@eN refs), chained UI actions, silent background tile mounting, and headless image capture (search_ui, ui_action, snip_ui).',
            tools: AUTHENTIC_UI_NAVIGATION_TOOLS.map((t) => t.name)
        });

        this.registerToolset({
            id: 'ARC_MCAD',
            heading: '3D Mechanical CAD & Enclosure Studio MCP Server (arc-mcad)',
            category: 'MCP_SERVER',
            description: 'Parametric 3D solid modeling (build123d / OpenCASCADE), clearance collision checks, cross-sections, feature detection, and STEP/STL/GLB export.',
            tools: AUTHENTIC_MCAD_TOOLS.map((t) => t.name)
        });

        this.registerToolset({
            id: 'ARC_BROWSER',
            heading: 'OpenCode Browse & Embedded WebView Automation MCP Server (arc-browser)',
            category: 'MCP_SERVER',
            description: '12 deterministic web automation tools across embedded Arc Browser tabs and external desktop browsers.',
            tools: AUTHENTIC_BROWSER_TOOLS.map((t) => t.name)
        });

        this.registerToolset({
            id: 'MEDIA',
            heading: 'Video Forensics & Contact Sheet MCP Server (media)',
            category: 'MCP_SERVER',
            description: 'FFprobe stream analysis, scene change detection, 3x3 timestamped contact sheets, and ROI frame extraction.',
            tools: AUTHENTIC_MEDIA_TOOLS.map((t) => t.name)
        });

        this.registerToolset({
            id: 'MCP',
            heading: 'External MCP Server Gateway (MCP / MCP:<server_name>)',
            category: 'MCP_SERVER',
            description: 'Gateway for registering, listing, and calling tools from external MCP servers.',
            tools: ['list_mcp_tools', 'external_tool_run', 'add_mcp_server']
        });
    }

    /**
     * Registers a new or custom toolset definition.
     */
    registerToolset(def: ToolsetDefinition): void {
        const key = def.id.toUpperCase().trim();
        if (!key) return;

        if (!this.toolsetRegistry.has(key)) {
            this.toolsetOrder.push(key);
        }
        this.toolsetRegistry.set(key, {
            ...def,
            id: key
        });
    }

    /**
     * Registers a single tool into the registry.
     */
    registerTool(tool: ToolDefinition): void {
        this.toolRegistry.set(tool.name, tool);
    }

    /**
     * Retrieves all registered toolset definitions in registration order.
     */
    getRegisteredToolsets(): ToolsetDefinition[] {
        return this.toolsetOrder.map((id) => this.toolsetRegistry.get(id)!).filter(Boolean);
    }

    /**
     * Retrieves raw ToolDefinition by tool name.
     */
    getToolDefinition(toolName: string): ToolDefinition | null {
        return this.toolRegistry.get(toolName) || null;
    }

    /**
     * Finds the toolset that owns a given tool name.
     */
    findToolsetForTool(toolName: string): ToolsetDefinition | null {
        for (const id of this.toolsetOrder) {
            const def = this.toolsetRegistry.get(id);
            if (def && def.tools.includes(toolName)) {
                return def;
            }
        }
        return null;
    }

    /**
     * Helper to test query against multiple text fields using regex or tokens.
     */
    matchesQueryFilter(query: string | any, ...fields: string[]): boolean {
        let q = '';
        if (typeof query === 'string') {
            q = query.trim();
        } else if (typeof query === 'object' && query !== null) {
            q = (query.query || '').trim();
        }
        if (!q) return true;

        const combined = fields.join(' ');

        // 1. Try regex match
        try {
            const re = new RegExp(q, 'i');
            if (re.test(combined)) {
                return true;
            }
        } catch {
            // Invalid regex: fall back to token search
        }

        // 2. Keyword token search
        const lowerCombined = combined.toLowerCase();
        const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return true;

        return tokens.every((token) => lowerCombined.includes(token));
    }

    /**
     * Core Tool Borrowing API: Search specialist tools.
     * Supports both plain string query or structured SearchSpecialistToolsInput.
     */
    async searchSpecialistTools(
        input: string | SearchSpecialistToolsInput = {}
    ): Promise<ToolsetSearchResult[] | ToolLookupResult | ToolsetSearchResult | string> {
        const params: SearchSpecialistToolsInput =
            typeof input === 'string' ? { query: input } : input;

        let spec = (params.specialist || '').toUpperCase().trim();
        const query = (params.query || '').trim();
        const exactTool = (params.tool_name || '').trim();
        let mcpServer = (params.mcp_server || '').trim();

        // Shorthand "MCP:<server_name>"
        if (spec.startsWith('MCP:')) {
            mcpServer = spec.substring(4).trim();
            spec = 'MCP';
        }
        // Map canonical hyphenated MCP server names onto their internal toolset registry keys
        const CANONICAL_MCP_TO_TOOLSET: Record<string, string> = {
            'ARC-DEBUG': 'HARDWARE_DEBUG',
            'ARC-BROWSER': 'ARC_BROWSER',
            'ARC-MCAD': 'ARC_MCAD',
            'ARC-UI-NAVIGATION': 'ARC_UI_NAVIGATION',
        };
        if (Object.hasOwn(CANONICAL_MCP_TO_TOOLSET, spec)) {
            spec = CANONICAL_MCP_TO_TOOLSET[spec];
        }

        // Exact tool lookup
        let lookupName = exactTool;
        if (!lookupName && query && this.toolRegistry.has(query)) {
            lookupName = query;
        }

        if (lookupName && !mcpServer) {
            const toolDef = this.toolRegistry.get(lookupName);
            const parentToolset = this.findToolsetForTool(lookupName);

            if (parentToolset && toolDef) {
                return {
                    tool_name: lookupName,
                    owner_type: parentToolset.category,
                    toolset: parentToolset.id,
                    heading: parentToolset.heading,
                    description: toolDef.description,
                    is_mutating: !!toolDef.metadata?.mutating,
                    next_step: `Call get_specialist_tool_schema(tool_name='${lookupName}') to load its JSON schema, then invoke ${lookupName}(...) directly by name.`
                };
            }
        }

        // Handle external MCP server query via live MCPClientManager discovery
        if (mcpServer) {
            const liveTools = await mcpClientManager.listTools(mcpServer);
            const filteredTools: ToolBrief[] = liveTools
                .filter((t) =>
                    this.matchesQueryFilter(query, t.name, t.description || '', mcpServer)
                )
                .map((t) => {
                    this.toolRegistry.set(t.name, {
                        name: t.name,
                        description: t.description || '',
                        parameters: t.inputSchema || { type: 'object', properties: {} },
                        metadata: { category: `MCP:${mcpServer}`, mutating: true },
                    });
                    return {
                        name: t.name,
                        description: t.description || `Tool on MCP server '${mcpServer}'.`,
                        is_mutating: true,
                        parallel_safe: false,
                    };
                });

            return [
                {
                    toolset: `MCP:${mcpServer}`,
                    heading: `External MCP Server Toolset: '${mcpServer}'`,
                    category: 'MCP_SERVER',
                    description: `Live tools provided by connected MCP server '${mcpServer}'.`,
                    tool_count: filteredTools.length,
                    tools: filteredTools,
                    reference_guide_hint: `Call get_specialist_tool_schema(specialist='MCP:${mcpServer}', tool_name='<tool>') to load its JSON schema, then invoke via external_tool_run(server_name='${mcpServer}', tool_name='<tool>', arguments={...}).`
                }
            ];
        }

        // Filter target toolsets
        let targetKeys: string[] = [];
        if (!spec || spec === 'ALL' || spec === '*') {
            // By default exclude redundant sub-categories from top-level "ALL" to prevent duplicate counts
            targetKeys = this.toolsetOrder.filter(
                (k) => !['OFFICE_DOCS', 'OFFICE_SHEETS', 'OFFICE_SLIDES', 'OFFICE_PDF'].includes(k)
            );
        } else {
            if (!this.toolsetRegistry.has(spec)) {
                throw new Error(`toolset '${spec}' not found. Available toolsets: ${this.toolsetOrder.join(', ')}`);
            }
            targetKeys = [spec];
        }

        const results: ToolsetSearchResult[] = [];

        for (const key of targetKeys) {
            const def = this.toolsetRegistry.get(key);
            if (!def) continue;

            const matchingBriefs: ToolBrief[] = [];

            for (const toolName of def.tools) {
                const toolDef = this.toolRegistry.get(toolName);
                const desc = toolDef ? toolDef.description : 'Specialist tool.';
                const mutating = !!toolDef?.metadata?.mutating;
                const parallelSafe = !!toolDef?.metadata?.parallelSafe;

                if (this.matchesQueryFilter(query, toolName, desc, def.heading, def.id, def.description)) {
                    matchingBriefs.push({
                        name: toolName,
                        description: desc,
                        is_mutating: mutating,
                        parallel_safe: parallelSafe
                    });
                }
            }

            if (matchingBriefs.length > 0 || (!query && targetKeys.length === 1)) {
                results.push({
                    toolset: def.id,
                    heading: def.heading,
                    category: def.category,
                    description: def.description,
                    reference_guide_hint: def.referenceGuideHint,
                    tool_count: matchingBriefs.length,
                    tools: matchingBriefs
                });
            }
        }

        return results;
    }

    /**
     * Implements ISubAgentDispatcher.searchSpecialistTools contract:
     * Returns matching ToolDefinition[] matching the query or options.
     * Capped to avoid blowing up LLM context with dozens of full schemas.
     */
    async searchTools(input: string | SearchSpecialistToolsInput | any): Promise<ToolDefinition[]> {
        let spec = '';
        let q = '';
        let limit = 12;

        if (typeof input === 'object' && input !== null) {
            spec = (input.specialist || '').toUpperCase().trim();
            q = (input.query || input.tool_name || '').trim();
            if (typeof input.limit === 'number' && input.limit > 0) {
                limit = Math.min(input.limit, 30);
            }
        } else {
            q = String(input || '').trim();
        }

        let candidateTools: ToolDefinition[] = [];
        if (spec && spec !== 'ALL' && spec !== '*') {
            const def = this.toolsetRegistry.get(spec);
            if (def) {
                candidateTools = def.tools
                    .map((name) => this.toolRegistry.get(name)!)
                    .filter(Boolean);
            }
        } else {
            candidateTools = Array.from(this.toolRegistry.values());
        }

        if (!q) {
            return candidateTools.slice(0, limit);
        }

        const filtered = candidateTools.filter((tool) =>
            this.matchesQueryFilter(
                q,
                tool.name,
                tool.description,
                JSON.stringify(tool.parameters || {})
            )
        );

        return filtered.slice(0, limit);
    }

    /**
     * Core Tool Borrowing API: Get schema for one or more specialist tools.
     * Supports single name, comma-separated names, or GetSpecialistToolSchemaInput.
     */
    async getSpecialistToolSchema(
        input: string | GetSpecialistToolSchemaInput
    ): Promise<ToolSchemaResult | ToolSchemaResult[]> {
        const params: GetSpecialistToolSchemaInput =
            typeof input === 'string' ? { tool_name: input } : input;

        const rawNames = (params.tool_name || '').trim();
        if (!rawNames) {
            throw new Error('tool_name is required');
        }

        const spec = (params.specialist || 'AUTO').toUpperCase().trim();

        // Support external MCP server format with live schema resolution
        if (spec.startsWith('MCP:')) {
            const mcpServer = params.specialist ? params.specialist.trim().slice(4).trim() : spec.substring(4).trim();
            const liveTools = await mcpClientManager.listTools(mcpServer);
            const reqNames = rawNames.split(',').map((s) => s.trim()).filter(Boolean);
            const results: ToolSchemaResult[] = reqNames.map((tName) => {
                const found = liveTools.find((t) => t.name === tName) || this.toolRegistry.get(tName);
                const schema = (found as any)?.inputSchema || (found as any)?.parameters || { type: 'object', properties: {} };
                const desc = found?.description || `Dynamic tool '${tName}' on MCP server '${mcpServer}'.`;
                return {
                    tool_name: tName,
                    owner_type: 'MCP_SERVER',
                    toolset: `MCP:${mcpServer}`,
                    heading: `External MCP Server: ${mcpServer}`,
                    description: desc,
                    is_mutating: true,
                    execution_plane: 'ClientOnly (MCP JSON-RPC)',
                    input_schema: schema,
                    usage: `Call external_tool_run(server_name='${mcpServer}', tool_name='${tName}', arguments={...}) or ${tName}(...) directly.`
                };
            });
            return results.length === 1 ? results[0] : results;
        }

        const toolNames = rawNames.split(',').map((s) => s.trim()).filter(Boolean);
        const loaded: ToolSchemaResult[] = [];

        for (const name of toolNames) {
            let resolvedToolset: ToolsetDefinition | null = null;

            if (spec !== 'AUTO' && spec !== 'ALL' && spec !== '') {
                const def = this.toolsetRegistry.get(spec);
                if (!def) {
                    throw new Error(`toolset '${spec}' not found. Available toolsets: ${this.toolsetOrder.join(', ')}`);
                }
                if (!def.tools.includes(name)) {
                    throw new Error(`tool '${name}' is not registered in toolset '${def.id}' (${def.heading})`);
                }
                resolvedToolset = def;
            } else {
                resolvedToolset = this.findToolsetForTool(name);
            }

            const toolDef = this.toolRegistry.get(name);
            if (!toolDef) {
                throw new Error(`tool '${name}' schema details not found in registry`);
            }

            const ownerType =
                resolvedToolset?.category === 'SUB_AGENT'
                    ? 'SPECIALIST_SUB_AGENT'
                    : resolvedToolset?.category || 'SPECIALIST_SUB_AGENT';

            const item: ToolSchemaResult = {
                tool_name: toolDef.name,
                owner_type: ownerType,
                toolset: resolvedToolset?.id || 'UNKNOWN',
                heading: resolvedToolset?.heading || 'Specialist Tool',
                description: toolDef.description,
                is_mutating: !!toolDef.metadata?.mutating,
                execution_plane: 'ClientOnly (IPC)',
                input_schema: toolDef.parameters,
                usage: `Call ${toolDef.name}(...) directly by name just like your core tools.`
            };

            if (resolvedToolset?.id === 'HARDWARE_DEBUG') {
                item.reference_guide_hint =
                    "Load the Hardware Debug Cloud Reference Guide via manage_context(action='load', doc='hardware_debug') for strategy-lock ('basic' vs 'pro') and probe-rs Silicon Trace rules.";
            }

            loaded.push(item);
        }

        return loaded.length === 1 ? loaded[0] : loaded;
    }
}

/**
 * Tool Definition for dynamic tool search (search_specialist_tools)
 */
export const SEARCH_SPECIALIST_TOOLS_TOOL: ToolDefinition = {
    name: 'search_specialist_tools',
    description:
        "Search and filter tools across Specialist Sub-Agents ('SHOPPEE', 'PICO', 'OFFICE'), MCP Servers ('arc-debug', 'knowledge', 'arc-browser', 'arc-mcad', 'arc-ui-navigation', 'MCP', 'MCP:<server_name>'), or 'ALL' using a filter, regex/keyword query, or exact tool_name.",
    parameters: {
        type: 'object',
        properties: {
            specialist: {
                type: 'string',
                description:
                    "Optional sub-agent ('SHOPPEE', 'PICO', 'OFFICE') or MCP server ('arc-debug', 'knowledge', 'arc-browser', 'arc-mcad', 'arc-ui-navigation', 'MCP') filter. Defaults to 'ALL'."
            },
            query: {
                type: 'string',
                description: "Optional regex pattern or keyword filter (e.g. '^debug_', 'chart|table', 'bom', 'schematic')."
            },
            tool_name: {
                type: 'string',
                description: 'Optional exact tool name to locate its owning sub-agent or MCP server.'
            },
            mcp_server: {
                type: 'string',
                description: "Optional external MCP server name (or '*' for all)."
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Tool Definition for dynamic schema retrieval (get_specialist_tool_schema)
 */
export const GET_SPECIALIST_TOOL_SCHEMA_TOOL: ToolDefinition = {
    name: 'get_specialist_tool_schema',
    description:
        'Load the full JSON Schema definition for one or more tools (by tool_name or comma-separated tool names) from any Specialist Sub-Agent or MCP Server. Once loaded, invoke the tool directly by its normal name.',
    parameters: {
        type: 'object',
        required: ['tool_name'],
        properties: {
            tool_name: {
                type: 'string',
                description: "Exact tool name or comma-separated list of tool names (e.g. 'debug_probe, debug_trace')."
            },
            specialist: {
                type: 'string',
                description: "Optional sub-agent ('SHOPPEE', 'PICO', 'OFFICE') or MCP server ID ('arc-debug', 'knowledge', 'arc-browser', 'arc-mcad', 'arc-ui-navigation'). Defaults to 'AUTO'."
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};
