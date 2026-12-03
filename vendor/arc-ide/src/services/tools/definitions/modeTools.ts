/**
 * Mode Tools - Allow AI to switch between operating modes
 * 
 * The change_mode tool lets the AI change its operating mode when needed
 * for different tool access or task focus.
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';

// Mode change callback - set by cloud chat runtime
let onModeChange: ((mode: string, reason: string) => void) | null = null;

export function setModeChangeCallback(callback: (mode: string, reason: string) => void) {
    onModeChange = callback;
}

// =============================================================================
// SWITCH MODE TOOL
// =============================================================================
export class SwitchModeTool implements ICopilotTool<{ mode: string; reason: string }> {
    readonly toolName = ToolName.ChangeMode;
    readonly description = `Switch to a different operating mode. Use ONLY when:
- Current mode lacks tools needed for the task
- User's request clearly belongs to a different mode
- You need to compile/upload (requires HARDWARE_DEBUG)
DO NOT switch just because a task could be done in another mode.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            mode: {
                type: 'string',
                enum: ['CODING', 'HARDWARE_DEBUG'],
                description: 'Target mode to switch to. Use HARDWARE_DEBUG to compile, upload and debug hardware.'
            },
            reason: {
                type: 'string',
                description: 'Brief reason for switching (e.g., "need edit_file to modify code")'
            }
        },
        required: ['mode', 'reason']
    };

    async invoke(params: { mode: string; reason: string }): Promise<ToolResult> {
        const { mode, reason } = params;

        // Validate mode
        const validModes = ['CODING', 'HARDWARE_DEBUG'];
        if (!validModes.includes(mode)) {
            return {
                content: `Invalid mode: ${mode}. Valid: ${validModes.join(', ')}`,
                isError: true
            };
        }

        // Trigger mode change via callback
        if (onModeChange) {
            onModeChange(mode, reason);
        }

        // Return confirmation with new mode's tools
        const modeTools: Record<string, string[]> = {
            CODING: ['manage_arduino_library', 'manage_arduino_sketch', 'manage_serial', 'edit_file', 'write_file', 'read_file', 'list_dir', 'explore_codebase', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'manage_web', 'change_mode', 'run_terminal_command', 'read_terminal_output', 'send_terminal_input', 'arduino_cli', 'data_agent', 'cloud_knowledge_agent'],
            HARDWARE_DEBUG: ['manage_arduino_sketch', 'debug_probe', 'manage_serial', 'debug_profile', 'arduino_cli', 'read_file', 'edit_file', 'write_file', 'list_dir', 'explore_codebase', 'manage_task', 'task_boundary', 'remember_fact', 'search_memories', 'memory_list', 'memory_search', 'memory_read', 'manage_web', 'run_terminal_command', 'read_terminal_output', 'send_terminal_input', 'arcnet_query', 'arcnet_learn'],
        };

        return {
            content: `✓ Switched to ${mode} mode.
Reason: ${reason}
Now available: ${modeTools[mode].join(', ')}`
        };
    }
}

// Mode switching is deprecated: All tools are standard Core or standard MCP tools.
// ToolRegistry.registerTool(new SwitchModeTool());
