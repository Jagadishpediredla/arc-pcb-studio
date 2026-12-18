/**
 * projectTools.ts — Formal Tool Definition for Arc IDE Project Management
 */

import { ToolName, ToolCategory } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolResult } from '../toolsService';
import { executeTool } from '../../tool_executor';

export class ManageProjectTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ManageProject;
    readonly description = 'Create, list, search, inspect, open, or delete Arc IDE projects (~/.arc/projects/ or custom path).';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            action: {
                type: 'string',
                enum: ['create', 'list', 'search', 'find', 'open', 'load', 'info', 'delete'],
                description: 'Project action.'
            },
            name: { type: 'string', description: 'Project name (e.g. "Pass4_Motor_Inverter", "SmartHub").' },
            path: { type: 'string', description: 'Full project directory path or directory to search.' },
            query: { type: 'string', description: 'Search query to filter projects by name or board.' },
            board: { type: 'string', description: 'Target development board (e.g. "ESP32 Dev Module", "STM32F405").' },
            fqbn: { type: 'string', description: 'Board FQBN (e.g. "esp32:esp32:esp32s3", "STMicroelectronics:stm32:GenF1").' },
            force_refresh: { type: 'boolean', description: 'Force re-scan of projects directory.' }
        },
        required: ['title', 'action']
    };

    async invoke(input: any, _signal?: AbortSignal): Promise<ToolResult> {
        try {
            const res = await executeTool(ToolName.ManageProject, input);
            const isErr = typeof res === 'string' && (res.includes('"status":"error"') || res.startsWith('Error'));
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// Register tool with ToolRegistry
import { ToolRegistry } from '../toolRegistry';
ToolRegistry.registerTool(new ManageProjectTool());
