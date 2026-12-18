/**
 * ToolRegistry - Tool registration system
 * Based on: microsoft/vscode-copilot-chat/src/extension/tools/common/toolsRegistry.ts
 */

import { ToolName } from './toolNames';
import { withToolTitleSchema } from './toolTitleSchema';

/**
 * JSON Schema property type for tool parameters
 */
export interface JSONSchemaProperty {
    type: string | string[];  // 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object' | string[]
    description: string;
    enum?: string[];
    items?: JSONSchemaProperty;  // For array types
    properties?: Record<string, JSONSchemaProperty>;  // For nested object types
    required?: string[];
}

/**
 * JSON Schema type for tool parameters (OpenAI/OpenRouter compatible)
 */
export interface JSONSchema {
    type: 'object';
    properties: Record<string, JSONSchemaProperty>;
    required?: string[];
}

/**
 * Result returned from tool invocation
 */
export interface ToolResult {
    content: string;
    isError?: boolean;
}

/**
 * Interface that all tools must implement
 */
export interface ICopilotTool<TInput = unknown, TResult = ToolResult> {
    /** Tool name from ToolName enum */
    readonly toolName: ToolName;

    /** Human-readable description for the LLM */
    readonly description: string;

    /** JSON Schema for tool parameters */
    readonly inputSchema: JSONSchema;

    /** Execute the tool */
    invoke(input: TInput, signal?: AbortSignal): Promise<TResult>;

    /** Optional: Prepare invocation (validation, confirmation) */
    prepareInvocation?(input: TInput): Promise<{ confirmationMessage?: string }>;
}

/**
 * Constructor type for tools (for dependency injection)
 */
export interface ICopilotToolCtor {
    readonly toolName: ToolName;
    new(...args: any[]): ICopilotTool<unknown>;
}

/**
 * Central registry for all tools.
 * Following Copilot pattern: singleton class instance.
 */
class ToolRegistryClass {
    private _tools = new Map<ToolName, ICopilotTool<unknown>>();
    private _toolCtors: ICopilotToolCtor[] = [];

    /**
     * Register a tool class (for lazy instantiation)
     */
    public registerToolClass(ctor: ICopilotToolCtor): void {
        this._toolCtors.push(ctor);
    }

    /**
     * Register a tool instance directly
     */
    public registerTool(tool: ICopilotTool<any, any>): void {
        const normalizedTool = withToolTitleSchema(tool, { requireTitle: true });
        this._tools.set(normalizedTool.toolName, normalizedTool);
    }

    /**
     * Get all registered tool constructors
     */
    public getToolCtors(): readonly ICopilotToolCtor[] {
        return this._toolCtors;
    }

    /**
     * Get a tool by name
     */
    public getTool(name: ToolName | string): ICopilotTool<unknown> | undefined {
        return this._tools.get(name as ToolName);
    }

    /**
     * Get all registered tools
     */
    public getTools(): Map<ToolName, ICopilotTool<unknown>> {
        return this._tools;
    }

    /**
     * Get all tool names
     */
    public getToolNames(): ToolName[] {
        return [...this._tools.keys()];
    }

    /**
     * Check if a tool is registered
     */
    public hasTool(name: ToolName | string): boolean {
        return this._tools.has(name as ToolName);
    }

    /**
     * Unregister a tool by name
     */
    public unregisterTool(name: ToolName | string): void {
        this._tools.delete(name as ToolName);
    }
}

// Singleton instance - following Copilot pattern
export const ToolRegistry = new ToolRegistryClass();

/**
 * Type guard to check if a value implements ICopilotTool
 */
export function isCopilotTool(value: unknown): value is ICopilotTool<unknown> {
    return (
        typeof value === 'object' &&
        value !== null &&
        'toolName' in value &&
        'description' in value &&
        'inputSchema' in value &&
        'invoke' in value
    );
}

// =============================================================================
// AGENT MODE SUPPORT
// =============================================================================

export type AgentMode = 'all' | 'code' | 'hardware' | 'chat' | 'office';

const MODE_TOOL_NAMES: Record<Exclude<AgentMode, 'all'>, string[]> = {
    chat: ['read_file', 'list_dir', 'explore_codebase', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'manage_web', 'deep_web_search', 'deep_web_fetch', 'arcnet_query', 'change_mode', 'data_agent', 'cloud_knowledge_agent'],
    code: ['manage_arduino_library', 'manage_arduino_sketch', 'manage_serial', 'edit_file', 'write_file', 'read_file', 'list_dir', 'explore_codebase', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'manage_web', 'deep_web_search', 'deep_web_fetch', 'change_mode', 'run_terminal_command', 'read_terminal_output', 'send_terminal_input', 'arduino_cli', 'data_agent', 'cloud_knowledge_agent', 'circuit_query', 'circuit_search', 'circuit_edit', 'circuit_generate'],
    hardware: ['manage_arduino_sketch', 'debug_probe', 'debug_profile', 'debug_trace', 'debug_crash', 'debug_snapshot', 'manage_serial', 'read_file', 'list_dir', 'explore_codebase', 'edit_file', 'write_file', 'manage_task', 'task_boundary', 'run_terminal_command', 'read_terminal_output', 'send_terminal_input', 'arcnet_query', 'arcnet_learn', 'arduino_cli', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'deep_web_search', 'deep_web_fetch', 'change_mode', 'circuit_query', 'circuit_search', 'circuit_edit', 'circuit_generate'],
    office: [
        'get_document_context', 'read_blocks', 'insert_content', 'replace_blocks', 'apply_commands', 'insert_image', 'insert_chart', 'edit_chart',
        'get_workbook_context', 'read_range', 'read_cells', 'read_formats', 'read_sheet_features', 'load_guide', 'propose_operations',
        'plan_deck', 'generate_deck', 'read_slide', 'edit_element', 'update_slide_style', 'audit_layout', 'insert_web_image', 'generate_image', 'analyze_media', 'ask_clarification',
        'get_pdf_context', 'read_page', 'search_text', 'add_annotation', 'summarize_section',
        'office_apply', 'office_scan', 'word_get_outline', 'word_navigate_to_page', 'word_read_page', 'word_edit_page', 'word_add_page', 'word_export_docx', 'office_set_margins', 'office_set_page_numbers', 'read_file', 'list_dir', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'manage_web', 'deep_web_search', 'deep_web_fetch', 'change_mode'
    ],
};

/**
 * Get tools available for a specific mode
 */
export function getToolsForMode(mode: AgentMode): { name: string, description: string }[] {
    const tools = ToolRegistry.getTools();
    const allowed = mode === 'all' ? null : new Set(MODE_TOOL_NAMES[mode]);
    return Array.from(tools.entries())
        .filter(([name]) => !allowed || allowed.has(String(name)))
        .map(([name, tool]) => ({
            name,
            description: tool.description
        }));
}

/**
 * Get tool names for a specific mode
 */
export function getToolNamesForMode(mode: AgentMode): string[] {
    const tools = ToolRegistry.getTools();
    const allowed = mode === 'all' ? null : new Set(MODE_TOOL_NAMES[mode]);
    return Array.from(tools.keys()).filter((name) => !allowed || allowed.has(String(name))); 
}

/**
 * Detect agent mode from the current view
 */
export function detectModeFromView(view: string): AgentMode {
    if (view.includes('code') || view.includes('editor')) return 'code';
    if (view.includes('monitor') || view.includes('serial')) return 'hardware';
    return 'all';
}
