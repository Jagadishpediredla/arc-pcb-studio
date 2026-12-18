import { IToolExecutor } from '../types';
import { syncPlanToTaskArtifact } from '../../taskPlanSync';
import { AgentJob, AgentJobManager } from './AgentJobManager';
import { ProgrammaticSandbox } from './ProgrammaticSandbox';
import { subAgentDraftManager } from './SubAgentDraftManager';
import { ToolBorrowingService } from './ToolBorrowingService';

export interface OrchestrationToolContext {
    executor?: IToolExecutor;
    jobManager: AgentJobManager;
    toolBorrowingService: ToolBorrowingService;
    callSpecialistAgent: (
        specialist: string,
        intent: string,
        message: string,
        history?: any[],
        isAsync?: boolean,
        images?: string[],
        signal?: AbortSignal
    ) => Promise<string>;
    spawnSpecialistJob: (
        specialist: string,
        intent: string,
        message: string,
        caller?: 'human' | 'agent',
        images?: string[]
    ) => Promise<{ jobId: string; status: string; message: string }>;
    getJob: (jobId: string) => AgentJob | undefined;
    listJobs: (filter?: 'all' | 'running' | 'completed') => any;
    cancelJob: (jobId: string) => boolean;
    executeOrchestrationTool: (toolName: string, args: Record<string, any>, signal?: AbortSignal) => Promise<any>;
}

async function runSandboxScript(ctx: OrchestrationToolContext, args: Record<string, any>): Promise<any> {
    const sandbox = new ProgrammaticSandbox({
        executor: ctx.executor || {
            executeTool: (name: string, toolArgs: any) => ctx.executeOrchestrationTool(name, toolArgs),
            hasTool: () => true,
            getAvailableTools: () => [],
        },
    });
    const scriptOutput = await sandbox.executeToolCall({
        script: args.script || '',
        language: args.language,
        timeout_seconds: args.timeout_seconds,
    });
    try {
        return JSON.parse(scriptOutput);
    } catch {
        return { success: true, result: scriptOutput };
    }
}

function resolveDeltaOrJobStatus(ctx: OrchestrationToolContext, args: Record<string, any>): any {
    const targetJobId = args.job_id || args.jobId || args.id;
    const targetRef = targetJobId || args.specialist || args.agent;
    const delta = subAgentDraftManager.getDeltaStatus(targetRef, 'MAIN_AGENT');
    if (delta.found) {
        return { id: delta.job_id, ...delta };
    }
    if (targetJobId) {
        const job = ctx.getJob(targetJobId);
        if (job) return job;
    }
    return {
        ...delta,
        status: 'not_found',
        error: `Job or sub-agent '${targetRef || 'unspecified'}' not found`,
    };
}

export async function searchSpecialistToolsHelper(
    toolBorrowingService: ToolBorrowingService,
    query: string | any
): Promise<any> {
    let rawQuery = '';
    let specialist = '';
    let limit = 10;
    let compact = true;
    if (typeof query === 'object' && query !== null) {
        rawQuery = (query.query || query.q || query.tool_name || '').trim();
        specialist = (query.specialist || query.namespace || '').trim();
        if (typeof query.limit === 'number' && query.limit > 0) {
            limit = Math.min(query.limit, 25);
        }
        if (query.compact === false || query.include_schemas === true) {
            compact = false;
        }
    } else {
        rawQuery = String(query || '').trim();
    }

    const results = await toolBorrowingService.searchTools({
        query: rawQuery,
        specialist: specialist || undefined,
        limit,
    });
    const tools = results.map((t) => {
        const desc = t.description?.slice(0, 140) || '';
        if (!compact) {
            return {
                name: t.name,
                description: desc,
                parameters: t.parameters,
            };
        }
        const props = (t.parameters && typeof t.parameters === 'object' && t.parameters.properties)
            ? Object.keys(t.parameters.properties)
            : [];
        const req = Array.isArray(t.parameters?.required) ? t.parameters.required : [];
        return {
            name: t.name,
            description: desc,
            ...(req.length > 0 ? { required: req } : {}),
            ...(props.length > 0 ? { params: props } : {}),
        };
    });

    return {
        total_matches: tools.length,
        showing: tools.length,
        compact,
        tools,
        hint: compact
            ? "Use 'borrow_tool' with tool_name (or compact=false) to load full JSON schema."
            : (tools.length >= limit ? `Showing top ${limit} tools.` : undefined),
    };
}

export async function getSpecialistToolSchemaHelper(
    toolBorrowingService: ToolBorrowingService,
    toolName: string
): Promise<any> {
    if (!toolName || typeof toolName !== 'string') {
        return {
            found: false,
            error: "Missing required 'tool_name' parameter.",
            available_toolsets: toolBorrowingService.getRegisteredToolsets().map((t) => t.id),
        };
    }

    const cleanName = toolName.includes('.') ? toolName.split('.').pop()! : toolName.trim();
    const schema =
        toolBorrowingService.getToolDefinition(cleanName) ||
        toolBorrowingService.getToolDefinition(toolName.trim());

    if (schema) {
        return {
            found: true,
            tool_name: schema.name,
            description: schema.description,
            parameters: schema.parameters,
        };
    }

    const matches = await toolBorrowingService.searchTools({ query: cleanName, limit: 5 });
    return {
        found: false,
        error: `Specialist tool '${toolName}' not found in registry.`,
        suggestions: (matches || []).map((m: any) => m.name),
    };
}

export async function executeSubAgentOrchestrationTool(
    ctx: OrchestrationToolContext,
    toolName: string,
    args: Record<string, any>,
    signal?: AbortSignal
): Promise<any> {
    switch (toolName) {
        case 'manage_subagents': {
            const action = (args.action || '').trim().toLowerCase();
            switch (action) {
                case 'call':
                    return ctx.callSpecialistAgent(
                        args.specialist,
                        args.intent || 'TASK',
                        args.message,
                        [],
                        false,
                        Array.isArray(args.images) ? args.images : undefined,
                        signal
                    );
                case 'spawn':
                case 'spawn_job':
                    return ctx.spawnSpecialistJob(
                        args.specialist,
                        args.intent || 'TASK',
                        args.message,
                        args.caller || 'agent',
                        Array.isArray(args.images) ? args.images : undefined
                    );
                case 'get_status':
                case 'status':
                    return resolveDeltaOrJobStatus(ctx, args);
                case 'list':
                case 'list_jobs':
                    return ctx.listJobs(args.filter || 'all');
                case 'cancel':
                case 'cancel_job': {
                    const targetJobId = args.job_id || args.jobId || args.id;
                    return {
                        success: ctx.cancelJob(targetJobId),
                        jobId: targetJobId,
                    };
                }
                case 'await': {
                    const targetJobId = args.job_id || args.jobId || args.id;
                    if (!targetJobId) throw new Error("manage_subagents with action='await' requires 'job_id'");
                    const awaitedJob = await ctx.jobManager.awaitJob(
                        targetJobId,
                        args.timeout_ms || 60000,
                        args.initial_delay_ms || 500,
                        args.max_delay_ms || 5000,
                        signal
                    );
                    return {
                        status: awaitedJob.status,
                        jobId: awaitedJob.id,
                        result: awaitedJob.result,
                        error: awaitedJob.error,
                        durationMs: awaitedJob.durationMs,
                    };
                }
                case 'search_tools':
                case 'search':
                    return searchSpecialistToolsHelper(ctx.toolBorrowingService, args);
                case 'borrow_tool':
                case 'schema':
                case 'get_tool_schema':
                    return getSpecialistToolSchemaHelper(
                        ctx.toolBorrowingService,
                        args.tool_name || args.tool || args.name
                    );
                case 'run_script':
                    return runSandboxScript(ctx, args);
                default:
                    throw new Error(`Invalid action '${args.action}' for manage_subagents. Valid actions: 'call', 'spawn', 'get_status', 'status', 'list', 'cancel', 'await', 'search_tools', 'borrow_tool', 'run_script'.`);
            }
        }
        case 'run_script':
            return runSandboxScript(ctx, args);
        case 'update_plan': {
            const planItems = Array.isArray(args.plan) ? args.plan : [];
            syncPlanToTaskArtifact(args).catch((e) => console.warn('[SubAgentDispatcher] syncPlanToTaskArtifact error:', e));
            const isClear = args.action === 'clear' || args.action === 'reset';
            return {
                status: 'success',
                message: isClear ? 'Plan cleared and synced to Tasks tab' : 'Plan updated and synced to Tasks tab',
                explanation: args.explanation || '',
                plan: isClear ? [] : planItems,
            };
        }
        case 'search_specialist_tools':
            return searchSpecialistToolsHelper(ctx.toolBorrowingService, args);
        case 'get_specialist_tool_schema':
            return getSpecialistToolSchemaHelper(
                ctx.toolBorrowingService,
                args.tool_name || args.tool || args.name
            );
        case 'call_specialist_agent':
            return ctx.callSpecialistAgent(
                args.specialist,
                args.intent || 'TASK',
                args.message,
                [],
                args.is_async ?? false,
                Array.isArray(args.images) ? args.images : undefined,
                signal
            );
        case 'spawn_subagent_job':
            return ctx.spawnSpecialistJob(
                args.specialist,
                args.intent || 'TASK',
                args.message,
                args.caller || 'agent',
                Array.isArray(args.images) ? args.images : undefined
            );
        case 'check_job_status':
            return resolveDeltaOrJobStatus(ctx, args);
        case 'list_active_jobs':
            return ctx.listJobs(args.filter || 'all');
        case 'cancel_job':
            return {
                success: ctx.cancelJob(args.job_id),
                jobId: args.job_id,
            };
        default: {
            if (ctx.executor) {
                return ctx.executor.executeTool(toolName, args, signal ? { signal } : undefined);
            }
            const borrowedDef = await getSpecialistToolSchemaHelper(ctx.toolBorrowingService, toolName);
            if (borrowedDef && borrowedDef.found) {
                throw new Error(`Borrowed tool '${toolName}' cannot run: no IToolExecutor configured on SubAgentDispatcher.`);
            }
            throw new Error(`Unknown orchestration tool: '${toolName}'`);
        }
    }
}
