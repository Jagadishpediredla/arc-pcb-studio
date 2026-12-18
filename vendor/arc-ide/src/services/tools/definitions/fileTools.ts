/**
 * File Tools - Core 5 (Source of Truth: ADK Engine Registry & Central ToolExecutor)
 * 
 * Standardized tools for file system operations in ARC IDE.
 * Fully aligned with OpenAI Codex and Antigravity standards.
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { executeTool } from '../../tool_executor';

// =============================================================================
// 1. LIST DIRECTORY
// =============================================================================
export class ListDirTool implements ICopilotTool<{
    directory_path?: string;
    path?: string;
    dir_path?: string;
    offset?: number;
    limit?: number;
    depth?: number;
    recursive?: boolean;
    file_type?: 'all' | 'code' | 'sketch' | 'config' | 'header' | string;
    title?: string;
    description?: string;
    explanation?: string;
}> {
    readonly toolName = ToolName.ListDir;
    readonly description = 'List directory entries with sizes and pagination.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            directory_path: { type: 'string', description: 'Directory path (default workspace root).' },
            depth: { type: 'number', description: 'Max recursion depth (default 1).' },
            recursive: { type: 'boolean', description: 'Traverse subdirectories up to depth 5.' },
            offset: { type: 'number', description: '1-based start index (default 1).' },
            limit: { type: 'number', description: 'Max entries to return (default 60, max 200).' },
            file_type: { type: 'string', enum: ['all', 'code', 'sketch', 'config', 'header'], description: 'Category/extension filter.' }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const output = await executeTool(this.toolName, input);
            const isError = typeof output === 'string' && output.startsWith('Error:');
            return { content: output, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// 2. READ FILE
// =============================================================================
export class ReadFileTool implements ICopilotTool<{
    path: string;
    file_path?: string;
    title?: string;
    start_line?: number;
    end_line?: number;
    offset?: number;
    limit?: number;
    mode?: 'full' | 'slice' | 'outline';
    full_file?: boolean;
    outline?: boolean;
    explanation?: string;
}> {
    readonly toolName = ToolName.ReadFile;
    readonly description = 'Read a file or line range from the workspace.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'File path to read.' },
            start_line: { type: 'number', description: '1-based inclusive start line.' },
            end_line: { type: 'number', description: '1-based inclusive end line.' },
            mode: { type: 'string', enum: ['full', 'slice', 'outline'], description: 'Read mode: full, slice, or outline (symbols only).' },
            full_file: { type: 'boolean', description: 'Force full read past 250-line preview limit.' }
        },
        required: ['title', 'path']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const output = await executeTool(this.toolName, input);
            const isError = typeof output === 'string' && output.startsWith('Error:');
            return { content: output, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// 3. WRITE FILE
// =============================================================================
export class WriteFileTool implements ICopilotTool<{
    path: string;
    file_path?: string;
    content: string;
    CodeContent?: string;
    title?: string;
    overwrite?: boolean;
    force?: boolean;
    append?: boolean;
    explanation?: string;
}> {
    readonly toolName = ToolName.WriteFile;
    readonly description = 'Write content to a file. Set overwrite: true to replace existing files.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'Target file path.' },
            content: { type: 'string', description: 'Complete file content.' },
            overwrite: { type: 'boolean', description: 'Overwrite if file already exists.' },
            append: { type: 'boolean', description: 'Append content to end of file.' }
        },
        required: ['title', 'path', 'content']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const output = await executeTool(this.toolName, input);
            const isError = typeof output === 'string' && output.startsWith('Error:');
            return { content: output, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// 4. EDIT FILE (Search/Replace)
// =============================================================================
export interface EditEntry {
    old_str: string;
    new_str: string;
    replace_all?: boolean;
    regex?: boolean;
    start_line?: number;
    end_line?: number;
}

export class EditFileTool implements ICopilotTool<{
    path: string;
    file_path?: string;
    title?: string;
    edits?: EditEntry[];
    old_str?: string;
    new_str?: string;
    old_string?: string;
    new_string?: string;
    TargetContent?: string;
    ReplacementContent?: string;
    replace_all?: boolean;
    start_line?: number;
    end_line?: number;
    explanation?: string;
}> {
    readonly toolName = ToolName.EditFile;
    readonly description = 'Edit an existing file using exact text replacement.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'Existing file path.' },
            edits: {
                type: 'array',
                description: 'Ordered replacements to apply.',
                items: {
                    type: 'object',
                    description: 'Edit entry',
                    properties: {
                        old_str: { type: 'string', description: 'Exact text to replace.' },
                        new_str: { type: 'string', description: 'Replacement text.' },
                        replace_all: { type: 'boolean', description: 'Replace all matches.' },
                        regex: { type: 'boolean', description: 'Treat old_str as regex.' },
                        start_line: { type: 'number', description: 'Start line bound.' },
                        end_line: { type: 'number', description: 'End line bound.' }
                    },
                    required: ['old_str', 'new_str']
                }
            }
        },
        required: ['title', 'path', 'edits']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const output = await executeTool(this.toolName, input);
            const isError = typeof output === 'string' && output.startsWith('Error:');
            return { content: output, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// 5. EXPLORE CODEBASE (Search)
// =============================================================================
export class ExploreCodebaseTool implements ICopilotTool<{
    query: string;
    pattern?: string;
    title?: string;
    dir_path?: string;
    path?: string;
    case_insensitive?: boolean;
    file_type?: string;
    type?: string;
    output_mode?: string;
    head_limit?: number;
    offset?: number;
    explanation?: string;
}> {
    readonly toolName = ToolName.ExploreCodebase;
    readonly description = 'Search file contents across the workspace using exact text or regex.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            query: { type: 'string', description: 'Text or regex pattern.' },
            dir_path: { type: 'string', description: 'Optional path scope.' },
            case_insensitive: { type: 'boolean', description: 'Case-insensitive match.' },
            file_type: { type: 'string', description: 'Extension filter (e.g. ts, cpp, ino).' },
            output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'], description: 'Output mode.' },
            head_limit: { type: 'number', description: 'Max results (default 100).' },
            offset: { type: 'number', description: 'Skip first N results.' }
        },
        required: ['title', 'query']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const output = await executeTool(this.toolName, input);
            const isError = typeof output === 'string' && output.startsWith('Error:');
            return { content: output, isError };
        } catch (e: any) {
            return { content: `Search error: ${e.message || String(e)}`, isError: true };
        }
    }
}

// =============================================================================
// REGISTER CORE 5 TOOLS
// =============================================================================
ToolRegistry.registerTool(new ReadFileTool());
ToolRegistry.registerTool(new WriteFileTool());
ToolRegistry.registerTool(new EditFileTool());
ToolRegistry.registerTool(new ListDirTool());
ToolRegistry.registerTool(new ExploreCodebaseTool());