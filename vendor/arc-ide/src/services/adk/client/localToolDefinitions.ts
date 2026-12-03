import { ToolRegistry } from '../../tools/toolRegistry';
import { withToolTitleSchema } from '../../tools/toolTitleSchema';
import { ARC_AGENT_CORE_TOOLS, EXTRA_CORE_TOOL_SCHEMAS } from '../../../utils/devHarnessBridge';
import type { ToolDefinition } from '../../agents/types';

export function resolveLocalAgentToolNames(_echoEnabled: boolean): string[] {
    // Keep the top-level API tools[] array 100% static across turns so KV prompt cache
    // never invalidates when toggling Echo mid-session. voice_response is invoked via
    // the permanent `external_tool_run` gateway (or embedded <tool_call> tag).
    return ARC_AGENT_CORE_TOOLS.filter(t => t !== 'change_mode');
}

export function buildLocalActiveToolDefinitions(echoEnabled: boolean): ToolDefinition[] {
    return buildLocalToolDefinitions(resolveLocalAgentToolNames(echoEnabled));
}

const PICO_WORKSPACE_TOOL_NAMES = [
    'read_file', 'edit_file', 'write_file', 'list_dir', 'explore_codebase',
    'run_terminal_command', 'read_terminal_output', 'send_terminal_input',
    'manage_project',
] as const;

export function buildPicoWorkspaceToolDefinitions(): ToolDefinition[] {
    return buildLocalToolDefinitions(PICO_WORKSPACE_TOOL_NAMES);
}

function buildLocalToolDefinitions(activeNames: readonly string[]): ToolDefinition[] {
    const toolDefs: ToolDefinition[] = [];
    const toolsMap = ToolRegistry.getTools();

    for (const name of activeNames) {
        const regTool = toolsMap.get(name as any);
        let description = '';
        let parameters: any = null;
        if (regTool) {
            description = regTool.description;
            parameters = JSON.parse(JSON.stringify(regTool.inputSchema || { type: 'object', properties: {} }));
        } else if (EXTRA_CORE_TOOL_SCHEMAS[name]) {
            description = EXTRA_CORE_TOOL_SCHEMAS[name].description;
            parameters = JSON.parse(JSON.stringify(EXTRA_CORE_TOOL_SCHEMAS[name].parameters || { type: 'object', properties: {} }));
        } else {
            continue;
        }

        toolDefs.push(withToolTitleSchema({
            name,
            description,
            parameters
        }));
    }

    return toolDefs;
}
