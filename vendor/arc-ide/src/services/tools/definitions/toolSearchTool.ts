/**
 * ToolSearchTool — Codex-Standard On-Demand Tool Discovery Tool
 * 
 * Exposes the tool_search capability to the Arc Agent:
 * - Discovers specialist tools from sub-agents (hardware_debug, shoppee, circuit, office, knowledge).
 * - Discovers external tools from connected MCP servers (~/.arc/mcp.json).
 * - Returns matching tools WITH their complete JSON input schemas for 1-Turn instant execution.
 */

import { ToolName, ToolCategory } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { toolDirectoryService } from '../toolDirectoryService';

export interface ToolSearchInput {
    title?: string;
    query: string;
    namespace?: string;
    limit?: number;
    compact?: boolean;
}

export class ToolSearchTool implements ICopilotTool<ToolSearchInput> {
    readonly toolName = ToolName.ToolSearch;
    readonly description = 'Search specialist sub-agent and MCP tool schemas by keyword for use via external_tool_run.';
    readonly category = ToolCategory.SubAgents;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            query: { type: 'string', description: 'Keyword(s) matching tool name, description, or parameters.' },
            namespace: { type: 'string', description: 'Filter by suite/server (e.g. pico, arc-pcb, arc-3d, office, shoppee).' },
            limit: { type: 'number', description: 'Max tools returned (default 8, max 20).' },
            compact: { type: 'boolean', description: 'Omit full JSON parameter schemas when true.' }
        },
        required: ['title', 'query']
    };

    async invoke(input: { title?: string; query: string; namespace?: string; limit?: number; compact?: boolean }): Promise<ToolResult> {
        try {
            const requestedLimit = input.limit !== undefined ? input.limit : 8;
            if (requestedLimit <= 0) {
                return {
                    content: `Requested limit is ${requestedLimit}. No tools returned.`
                };
            }

            const matches = await toolDirectoryService.searchTools(
                input.query,
                input.namespace,
                requestedLimit
            );

            if (matches.length === 0) {
                return {
                    content: `No specialized tools found matching query "${input.query}"${input.namespace ? ` in namespace "${input.namespace}"` : ''}. Check the <tools_information> catalog in your system context for available tool sets.`
                };
            }

            const sections: string[] = [
                `### Discovered ${matches.length} matching tool(s):\n`
            ];

            for (const t of matches) {
                if (input.compact) {
                    sections.push(
                        `#### \`${t.name}\` (${t.namespace})\n` +
                        `- **Description**: ${t.description}\n` +
                        `- **Execution**: \`${t.invocationFormat}\`\n`
                    );
                } else {
                    sections.push(
                        `#### \`${t.name}\` (${t.namespace})\n` +
                        `- **Description**: ${t.description}\n` +
                        `- **Parameters Schema**:\n\`\`\`json\n${JSON.stringify(t.parameters)}\n\`\`\`\n` +
                        `- **Execution**: \`${t.invocationFormat}\`\n`
                    );
                }
            }

            return {
                content: sections.join('\n')
            };
        } catch (err: any) {
            return {
                content: `Tool search error: ${err?.message || String(err)}`,
                isError: true
            };
        }
    }
}

// Auto-register into ToolRegistry
ToolRegistry.registerTool(new ToolSearchTool());
