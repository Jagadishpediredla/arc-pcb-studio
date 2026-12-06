/**
 * RunScriptTool — Programmatic In-Process Python & JS Script Execution
 * 
 * Exposes run_script to the agent and ToolRegistry with full access to
 * in-app tools via the arc.* bridge (e.g. arc.manage_serial, arc.read_file,
 * arc.write_file, arc.manage_arduino_sketch, arc.arduino_cli).
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { ProgrammaticSandbox, ScriptLanguage } from '../../agents/orchestration/ProgrammaticSandbox';
import { executeTool } from '../../tool_executor';

export class RunScriptTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.RunScript;
    readonly description = 'Run a JS/TS script in-process with arc.* tool bridge (arc.read_file, arc.write_file, JSON) for batch multi-step operations. Prefer language: "javascript" (works offline in standalone builds without Python).';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            script: { type: 'string', description: 'JS/TS or Python code using arc.* helpers.' },
            language: { type: 'string', enum: ['javascript', 'js', 'typescript', 'ts', 'python', 'py'], description: 'Script language (ALWAYS use "javascript" in standalone ECAD builds; python requires desktop PTY).' },
            timeout_seconds: { type: 'integer', description: 'Timeout seconds (1-60, default 30).' }
        },
        required: ['title', 'script']
    };

    private sandbox: ProgrammaticSandbox;

    constructor() {
        this.sandbox = new ProgrammaticSandbox({
            executor: {
                executeTool: async (toolName: string, args: any) => {
                    return await executeTool(toolName, args);
                },
                hasTool: (_name: string) => true,
                getAvailableTools: () => []
            }
        });
    }

    async invoke(input: {
        title?: string;
        script: string;
        language?: ScriptLanguage;
        timeout_seconds?: number;
    }, _signal?: AbortSignal): Promise<ToolResult> {
        if (!input.script || !input.script.trim()) {
            return { content: 'Error: script cannot be empty.', isError: true };
        }
        try {
            const rawOutput = await this.sandbox.executeToolCall({
                script: input.script,
                language: input.language,
                timeout_seconds: input.timeout_seconds
            });
            const parsed = (() => { try { return JSON.parse(rawOutput); } catch { return null; } })();
            if (parsed?.status === 'error') {
                return { content: `Script Execution Error (${parsed.language || 'unknown'}):\n${parsed.error || rawOutput}`, isError: true };
            }
            return { content: rawOutput };
        } catch (e: any) {
            return { content: `Error running script: ${e?.message || String(e)}`, isError: true };
        }
    }
}

ToolRegistry.registerTool(new RunScriptTool());
