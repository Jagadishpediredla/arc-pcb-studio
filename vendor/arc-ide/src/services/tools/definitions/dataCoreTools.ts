import { localADK } from '../../local_adk';
import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { memxFactory } from '../../MemxFactoryService';

class DataCoreListSessionsTool implements ICopilotTool<{ path?: string }> {
    readonly toolName = ToolName.DataCoreListSessions;

    readonly description = `List DataCore sensor-data sessions for the current project.
Use this first to discover valid session IDs before requesting stats/profile/script results.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            path: {
                type: 'string',
                description: 'Optional absolute project root path. Leave empty to use current workspace.'
            }
        },
        required: []
    };

    async invoke(input: { path?: string }): Promise<ToolResult> {
        const sessions = await localADK.listDataSessions(input.path);
        return {
            content: JSON.stringify({ count: sessions.length, sessions }, null, 2)
        };
    }
}

class DataCoreGetSessionStatsTool implements ICopilotTool<{ session_id: string; path?: string }> {
    readonly toolName = ToolName.DataCoreGetSessionStats;

    readonly description = `Get summary statistics for one DataCore session.
Returns sample count, channels, duration, CSV size, and per-channel min/max/mean.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            session_id: {
                type: 'string',
                description: 'DataCore session ID, for example session_1730000000_ab12cd34.'
            },
            path: {
                type: 'string',
                description: 'Optional absolute project root path.'
            }
        },
        required: ['session_id']
    };

    async invoke(input: { session_id: string; path?: string }): Promise<ToolResult> {
        const stats = await localADK.getDataSessionStats(input.session_id, input.path);
        if (!stats) {
            return {
                content: `No session stats found for ${input.session_id}`,
                isError: true
            };
        }

        return {
            content: JSON.stringify(stats, null, 2)
        };
    }
}

class DataCoreRunRhaiScriptTool implements ICopilotTool<{ session_id: string; script: string; path?: string }> {
    readonly toolName = ToolName.DataCoreRunRhaiScript;

    readonly description = `Execute Rhai script against a DataCore session CSV through safe built-in functions.
Available functions: mean(col), min(col), max(col), sum(col), median(col), p95(col), std(col), count(col), first(col), last(col), range(col), variance(col), percentile(col, p), sample(col, n), corr(col_a, col_b), has_column(col), rows(), columns().`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            session_id: {
                type: 'string',
                description: 'DataCore session ID.'
            },
            script: {
                type: 'string',
                description: 'Rhai script returning JSON-compatible output, for example #{mean_ch1: mean("ch1")}. '
            },
            path: {
                type: 'string',
                description: 'Optional absolute project root path.'
            }
        },
        required: ['session_id', 'script']
    };

    async invoke(input: { session_id: string; script: string; path?: string }): Promise<ToolResult> {
        const result = await localADK.runDataRhaiScript(input.session_id, input.script, input.path);
        if (!result) {
            return {
                content: `Rhai execution failed for ${input.session_id}`,
                isError: true
            };
        }

        return {
            content: JSON.stringify(result, null, 2)
        };
    }
}


class DataCoreGetPythonEnvTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.DataCoreGetPythonEnv;

    readonly description = `Inspect the local Python environment available to DataCore on this machine.
Returns whether Python exists and whether Pandas/NumPy are installed.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {},
        required: []
    };

    async invoke(): Promise<ToolResult> {
        const info = await localADK.getDataPythonEnv();
        if (!info) {
            return {
                content: 'Python environment check failed',
                isError: true
            };
        }
        return {
            content: JSON.stringify(info, null, 2)
        };
    }
}

class DataCoreRunPythonTool implements ICopilotTool<{ session_id: string; script: string; path?: string }> {
    readonly toolName = ToolName.DataCoreRunPython;

    readonly description = `Execute a local Python analysis script against one DataCore session.
Use this only for advanced dataframe-style analysis when Rhai is not enough.
The script runs with access to these environment variables: ARC_DATACORE_CSV_PATH, ARC_DATACORE_SESSION_DIR, ARC_DATACORE_PROJECT_ROOT.
If your script assigns a JSON-serializable object to \`result\`, ARC returns it as structured JSON.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            session_id: {
                type: 'string',
                description: 'DataCore session ID.'
            },
            script: {
                type: 'string',
                description: 'Python script body. Prefer setting a JSON-serializable variable named result.'
            },
            path: {
                type: 'string',
                description: 'Optional absolute project root path.'
            }
        },
        required: ['session_id', 'script']
    };

    async invoke(input: { session_id: string; script: string; path?: string }): Promise<ToolResult> {
        const result = await localADK.runDataPythonScript(input.session_id, input.script, input.path);
        if (!result) {
            return {
                content: `Python execution failed for ${input.session_id}`,
                isError: true
            };
        }
        return {
            content: JSON.stringify(result, null, 2)
        };
    }
}

class CallSpecialistAgentTool implements ICopilotTool<{ specialist: string; intent: string; message: string }> {
    readonly toolName = ToolName.CallSpecialistAgent;

    readonly description = 'Delegate a task or query to a specialist sub-agent (SHOPPEE, PICO, or OFFICE).';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            specialist: {
                type: 'string',
                enum: ['SHOPPEE', 'PICO', 'OFFICE'],
                description: 'Target specialist agent.'
            },
            intent: {
                type: 'string',
                enum: ['TASK', 'QUESTION', 'SHARE_INFO'],
                description: 'Call intent.'
            },
            message: {
                type: 'string',
                description: 'Explicit task, context, and expected deliverables.'
            }
        },
        required: ['title', 'specialist', 'intent', 'message']
    };

    async invoke(params: { specialist: string; intent?: string; message: string }): Promise<ToolResult> {
        try {
            const { SubAgentDispatcher } = await import('../../agents/orchestration/SubAgentDispatcher');
            const dispatcher = new SubAgentDispatcher();
            const res = await dispatcher.callSpecialistAgent(
                params.specialist as any,
                (params.intent as any) || 'TASK',
                params.message
            );
            return {
                content: typeof res === 'string' ? res : JSON.stringify(res, null, 2),
                isError: false
            };
        } catch (err: any) {
            return {
                content: `Specialist agent error: ${err.message || String(err)}`,
                isError: true
            };
        }
    }
}

class DataCoreIngestMemexTool implements ICopilotTool<{ url: string; title?: string }> {
    readonly toolName = ToolName.DataCoreIngestMemex;

    readonly description = `Industrial Ingestion: Extract knowledge from a YouTube video, PDF, or Markdown source and store it as a .memx capsule in the project's memex vault.
Use this for capturing long-term project knowledge from external sources.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            url: {
                type: 'string',
                description: 'The source URL (YouTube) or identifier.'
            },
            title: {
                type: 'string',
                description: 'Optional descriptive title for the knowledge capsule.'
            }
        },
        required: ['url']
    };

    async invoke(input: { url: string; title?: string }): Promise<ToolResult> {
        try {
            const savedPath = await memxFactory.ingestYouTube(input.url, input.title);
            return {
                content: `Successfully ingested knowledge into industrial capsule: ${savedPath}. The data is now part of the project memex.`
            };
        } catch (error: any) {
            return {
                content: `Ingestion failed: ${error.message || String(error)}`,
                isError: true
            };
        }
    }
}

ToolRegistry.registerTool(new DataCoreListSessionsTool());
ToolRegistry.registerTool(new DataCoreGetSessionStatsTool());
ToolRegistry.registerTool(new DataCoreRunRhaiScriptTool());
ToolRegistry.registerTool(new DataCoreGetPythonEnvTool());
ToolRegistry.registerTool(new DataCoreRunPythonTool());
ToolRegistry.registerTool(new DataCoreIngestMemexTool());
ToolRegistry.registerTool(new CallSpecialistAgentTool());
