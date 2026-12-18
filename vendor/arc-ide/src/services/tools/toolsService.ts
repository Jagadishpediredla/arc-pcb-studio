/**
 * ToolsService - Tool invocation and validation
 * Based on: microsoft/vscode-copilot-chat/src/extension/tools/common/toolsService.ts
 */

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
 * CSP-safe, zero-eval recursive JSON Schema validator with type coercion.
 * Avoids AJV's `new Function(...)` code generation which triggers WebView2/Tauri
 * Content-Security-Policy `EvalError` and dumps inline script sha256 hashes.
 */
function validateSchemaCspSafe(
    schema: any,
    data: any,
    path = '',
    errors: string[] = []
): boolean {
    if (!schema || typeof schema !== 'object') return true;

    if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
        const ok = schema.anyOf.some((sub: any) => validateSchemaCspSafe(sub, data, path, []));
        if (!ok) errors.push(`${path || 'input'} does not match any allowed schema`);
        return ok;
    }
    if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
        const ok = schema.oneOf.some((sub: any) => validateSchemaCspSafe(sub, data, path, []));
        if (!ok) errors.push(`${path || 'input'} does not match expected schema`);
        return ok;
    }

    const expectedType = schema.type;
    if (expectedType === 'object' || (!expectedType && (schema.properties || schema.required))) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            errors.push(`${path || 'input'} must be an object`);
            return false;
        }
        if (Array.isArray(schema.required)) {
            for (const reqKey of schema.required) {
                if (data[reqKey] === undefined) {
                    errors.push(`must have required property '${reqKey}'`);
                }
            }
        }
        if (schema.properties && typeof schema.properties === 'object') {
            for (const [propKey, propSchema] of Object.entries<any>(schema.properties)) {
                if (data[propKey] === undefined) continue;
                // Coerce primitive types when safe (matching AJV coerceTypes: true)
                const propType = propSchema?.type;
                const val = data[propKey];
                if (propType === 'string' && (typeof val === 'number' || typeof val === 'boolean')) {
                    data[propKey] = String(val);
                } else if ((propType === 'number' || propType === 'integer') && typeof val === 'string' && val.trim() !== '') {
                    const num = Number(val);
                    if (!Number.isNaN(num)) data[propKey] = num;
                } else if (propType === 'boolean' && typeof val === 'string') {
                    if (val === 'true') data[propKey] = true;
                    else if (val === 'false') data[propKey] = false;
                }
                const subPath = path ? `${path}.${propKey}` : propKey;
                validateSchemaCspSafe(propSchema, data[propKey], subPath, errors);
            }
        }
        return errors.length === 0;
    }

    if (expectedType === 'array') {
        if (!Array.isArray(data)) {
            errors.push(`${path || 'input'} must be an array`);
            return false;
        }
        if (schema.items && typeof schema.items === 'object') {
            for (let i = 0; i < data.length; i++) {
                validateSchemaCspSafe(schema.items, data[i], `${path}[${i}]`, errors);
            }
        }
        return errors.length === 0;
    }

    if (expectedType === 'string' && typeof data !== 'string') {
        errors.push(`${path || 'input'} must be string`);
        return false;
    }
    if (expectedType === 'number' && (typeof data !== 'number' || Number.isNaN(data))) {
        errors.push(`${path || 'input'} must be number`);
        return false;
    }
    if (expectedType === 'integer' && (typeof data !== 'number' || !Number.isInteger(data))) {
        errors.push(`${path || 'input'} must be integer`);
        return false;
    }
    if (expectedType === 'boolean' && typeof data !== 'boolean') {
        errors.push(`${path || 'input'} must be boolean`);
        return false;
    }

    if (Array.isArray(schema.enum) && !schema.enum.includes(data)) {
        errors.push(`${path || 'input'} must be one of: ${schema.enum.join(', ')}`);
        return false;
    }
    if (typeof data === 'number') {
        if (typeof schema.minimum === 'number' && data < schema.minimum) {
            errors.push(`${path || 'input'} must be >= ${schema.minimum}`);
            return false;
        }
        if (typeof schema.maximum === 'number' && data > schema.maximum) {
            errors.push(`${path || 'input'} must be <= ${schema.maximum}`);
            return false;
        }
    }

    return errors.length === 0;
}

/**
 * ToolsService - Handles tool invocation and validation
 * Following Copilot pattern: CSP-safe schema validation, central invocation
 */
export class ToolsService {
    /**
     * Validate tool input against its schema
     */
    validateInput(toolName: string, input: unknown): ToolValidationResult {
        const tool = ToolRegistry.getTool(toolName);
        if (!tool) {
            return { valid: false, error: `Tool "${toolName}" not found` };
        }

        // Clean input: remove null values to prevent type errors on optional fields
        let cleanInput = input;
        if (input && typeof input === 'object' && !Array.isArray(input)) {
            const obj = { ...(input as Record<string, unknown>) };
            for (const key of Object.keys(obj)) {
                if (obj[key] === null) {
                    delete obj[key];
                }
            }
            cleanInput = obj;
        }

        const errors: string[] = [];
        if (validateSchemaCspSafe(tool.inputSchema, cleanInput ?? {}, '', errors)) {
            return { valid: true, input: cleanInput };
        }

        return { valid: false, error: `Invalid input: ${errors.join(', ')}` };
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
