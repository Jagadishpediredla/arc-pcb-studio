/**
 * ToolsService - Tool invocation and validation
 * Based on: microsoft/vscode-copilot-chat/src/extension/tools/common/toolsService.ts
 */

import Ajv, { ValidateFunction } from 'ajv';
import { ToolName } from './toolNames';
import { ICopilotTool, ToolRegistry, ToolResult } from './toolRegistry';
import { transientMemory } from '../agent/TransientMemory';
import { telemetryClient } from '../telemetry/telemetryClient';

/**
 * Result of tool input validation
 */
export type ToolValidationResult =
    | { valid: true; input: unknown }
    | { valid: false; error: string };

/**
 * Tool definition in OpenAI format (for LLM tool calling)
 */
/**
 * ToolsService - Handles tool invocation and validation
 * Following Copilot pattern: validation with AJV, central invocation
 */
export class ToolsService {
    private ajv = new Ajv({ coerceTypes: true, allErrors: true });
    private schemaCache = new Map<string, ValidateFunction>();

    /**
     * Validate tool input against its schema
     */
    validateInput(toolName: string, input: unknown): ToolValidationResult {
        const tool = ToolRegistry.getTool(toolName);
        if (!tool) {
            return { valid: false, error: `Tool "${toolName}" not found` };
        }

        // Clean input: remove null values to prevent AJV type errors on optional fields
        let cleanInput = input;
        if (input && typeof input === 'object') {
            const obj = { ...input as any };
            for (const key of Object.keys(obj)) {
                if (obj[key] === null) {
                    delete obj[key];
                }
            }
            cleanInput = obj;
        }

        // Get or compile schema validator
        let validate = this.schemaCache.get(toolName);
        if (!validate) {
            try {
                validate = this.ajv.compile(tool.inputSchema);
                this.schemaCache.set(toolName, validate);
            } catch (e) {
                console.warn(`[ToolsService] Error compiling schema for ${toolName}:`, e);
                // If schema compilation fails, allow the input through
                return { valid: true, input: cleanInput };
            }
        }

        // Validate
        if (validate(cleanInput ?? {})) {
            return { valid: true, input: cleanInput };
        }

        // Format validation errors
        const errors = validate.errors?.map(e => e.message || `${e.instancePath} is invalid`).join(', ');
        return { valid: false, error: `Invalid input: ${errors}` };
    }

    /**
     * Invoke a tool by name
     */
    async invokeTool(
        toolName: string,
        input: unknown,
        signal?: AbortSignal
    ): Promise<ToolResult> {
        const tool = ToolRegistry.getTool(toolName);
        if (!tool) {
            return { content: `Error: Tool "${toolName}" not found`, isError: true };
        }

        // Validate input first
        const validation = this.validateInput(toolName, input);
        if (!validation.valid) {
            const errorResult = validation as { valid: false; error: string };
            return { content: `Error: ${errorResult.error}`, isError: true };
        }

        try {
            console.log(`[ToolsService] Invoking ${toolName} with:`, input);
            const result = await tool.invoke(validation.input, signal);

            // Record in Transient Memory (Automatic Memory)
            const contentStr = typeof result.content === 'string' ? result.content : JSON.stringify(result.content || '');
            const summary = contentStr.slice(0, 100) + (contentStr.length > 100 ? '...' : '');

            if (!result.isError) {
                transientMemory.recordToolCall(toolName, `Success: ${summary}`);
            } else {
                transientMemory.recordToolCall(toolName, `FAILED: ${summary}`);
                telemetryClient.trackError('tool_error', summary, { tool: toolName });
            }

            console.log(`[ToolsService] ${toolName} result summary:`, summary);
            return result;
        } catch (error: any) {
            console.error(`[ToolsService] Error invoking ${toolName}:`, error);
            telemetryClient.trackError('tool_error', error?.message || 'Tool exception', { tool: toolName });
            return {
                content: `Error executing ${toolName}: ${error.message}`,
                isError: true
            };
        }
    }

    /**
     * Get a tool by name
     */
    getTool(name: string): ICopilotTool<unknown> | undefined {
        return ToolRegistry.getTool(name);
    }

    /**
     * Get all available tool names
     */
    getAvailableTools(): ToolName[] {
        return ToolRegistry.getToolNames();
    }

    /**
     * Check if a tool exists
     */
    hasTool(name: string): boolean {
        return ToolRegistry.hasTool(name);
    }
}

// Default singleton instance
export const toolsService = new ToolsService();
