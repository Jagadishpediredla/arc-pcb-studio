/**
 * SubAgentDispatcher — Synchronous Specialist Sub-Agent Intercom & Delegation Engine
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Ported from: ArcCloud/internal/agent/sub_agents.go & ArcCloud/internal/tools/agent_as_tool/agent_tools.go
 * 
 * Dispatches inter-agent communication calls via call_specialist_agent:
 * - Wraps message with communication intent: "[COMMUNICATION INTENT: <intent>]\n\n<message>"
 * - Routes to active sub-agents: SHOPPEE, PICO, OFFICE
 * - Rejects HARDWARE_DEBUG with explicit MCP Server guidance
 * - Circular delegation guard: detects and halts recursive delegation cycles
 * - 0ms local execution with full event streaming and session synchronization
 */

import {
    ISubAgentDispatcher,
    ISpecialistAgent,
    IBYOKProviderClient,
    IToolExecutor,
    AgentProgressEvent,
    SpecialistTurnResult,
    ModelMessage
} from '../types';
import { CloudFallbackAdapter } from '../core/CloudFallbackAdapter';
import { ShoppeeAgent } from '../specialists/ShoppeeAgent';
import { PicoAgent } from '../specialists/PicoAgent';
import { OfficeAgent } from '../specialists/OfficeAgent';
import { ToolBorrowingService } from './ToolBorrowingService';
import { AgentJobManager, AgentJob, JobStatus } from './AgentJobManager';
import {
    executeSubAgentOrchestrationTool,
    getSpecialistToolSchemaHelper,
    searchSpecialistToolsHelper,
} from './subAgentToolExecutor';
import { adaptiveSteeringManager } from '../core/AdaptiveSteeringManager';
import { getDefaultBYOKProvider } from '../core/defaultBYOKProvider';
import { resolveActiveBYOKProvider } from '../core/resolveActiveProvider';
import { executeSyncedSpecialistTurn } from './subAgentTurnRunner';

export type SpecialistName = 'SHOPPEE' | 'PICO' | 'OFFICE';

export interface SubAgentDispatcherOptions {
    shoppeeAgent?: ISpecialistAgent;
    picoAgent?: ISpecialistAgent;
    officeAgent?: ISpecialistAgent;
    provider?: IBYOKProviderClient;
    executor?: IToolExecutor;
    toolBorrowingService?: ToolBorrowingService;
    jobManager?: AgentJobManager;
    maxDelegationDepth?: number;
    onProgress?: (event: AgentProgressEvent) => void;
}

export class SubAgentDispatcher implements ISubAgentDispatcher {
    private shoppeeAgent?: ISpecialistAgent;
    private picoAgent?: ISpecialistAgent;
    private officeAgent?: ISpecialistAgent;

    private provider: IBYOKProviderClient;
    private hasCustomProvider: boolean;
    private customAgentKeys: Set<string> = new Set();
    private executor?: IToolExecutor;
    private toolBorrowingService: ToolBorrowingService;
    private jobManager: AgentJobManager;
    private maxDelegationDepth: number;
    private onProgress?: (event: AgentProgressEvent) => void;

    // Shared static call stack for circular delegation tracking across instances
    private static sharedDelegationStack: { specialist: string; timestamp: number }[] = [];
    private activeDelegationStack: { specialist: string; timestamp: number }[] = [];

    private pruneStaleDelegations(maxAgeMs: number = 600000): void {
        const cutoff = Date.now() - maxAgeMs;
        this.activeDelegationStack = this.activeDelegationStack.filter((e: any) => typeof e === 'string' || e.timestamp > cutoff);
        SubAgentDispatcher.sharedDelegationStack = SubAgentDispatcher.sharedDelegationStack.filter(
            (e: any) => typeof e === 'string' || e.timestamp > cutoff
        );
    }

    constructor(options: SubAgentDispatcherOptions = {}) {
        this.hasCustomProvider = Boolean(options.provider);
        this.provider = options.provider || getDefaultBYOKProvider();
        this.executor = options.executor;
        this.toolBorrowingService = options.toolBorrowingService || new ToolBorrowingService();
        this.jobManager = options.jobManager || new AgentJobManager();
        this.maxDelegationDepth = options.maxDelegationDepth || 5;
        this.onProgress = options.onProgress;

        if (options.shoppeeAgent) {
            this.shoppeeAgent = options.shoppeeAgent;
            this.customAgentKeys.add('SHOPPEE');
        }
        if (options.picoAgent) {
            this.picoAgent = options.picoAgent;
            this.customAgentKeys.add('PICO');
        }
        if (options.officeAgent) {
            this.officeAgent = options.officeAgent;
            this.customAgentKeys.add('OFFICE');
        }
    }

    /**
     * Gets the background job manager instance.
     */
    getJobManager(): AgentJobManager {
        return this.jobManager;
    }



    /**
     * Resolves specialist agent instance by name (strictly 3 sub-agents: SHOPPEE, PICO, OFFICE).
     */
    getAgentInstance(specialist: string): ISpecialistAgent {
        const raw = (specialist || '').trim().toUpperCase();
        switch (raw) {
            case 'SHOPPEE':
                return this.getShoppeeAgent();
            case 'PICO':
                return this.getPicoAgent();
            case 'OFFICE':
                return this.getOfficeAgent();
            case 'HARDWARE_DEBUG':
                throw new Error("HARDWARE_DEBUG is an MCP Server ('arc-debug'), not a sub-agent. Query its tools on-demand via tool_search('arc-debug') and execute via external_tool_run(server_name='arc-debug', tool_name=...), or inspect its skill at ~/.arc/skills/hardware_debug/SKILL.md.");
            case 'KNOWLEDGE':
            case 'DATACORE':
                throw new Error("KNOWLEDGE is an MCP Server ('knowledge') and documentation, not a sub-agent. Query its tools on-demand via tool_search('knowledge') and execute via external_tool_run(server_name='knowledge', tool_name=...), or read documentation files via read_file.");
            default:
                throw new Error(`unknown specialist '${specialist}': valid active sub-agents are SHOPPEE, PICO, OFFICE`);
        }
    }

    /**
     * Lazily gets or instantiates ShoppeeAgent.
     */
    getShoppeeAgent(): ISpecialistAgent {
        if (!this.shoppeeAgent) {
            this.shoppeeAgent = new ShoppeeAgent({
                provider: this.provider,
                executor: this.executor
            });
        }
        return this.shoppeeAgent;
    }

    /**
     * Lazily gets or instantiates PicoAgent.
     */
    getPicoAgent(): ISpecialistAgent {
        if (!this.picoAgent) {
            this.picoAgent = new PicoAgent({
                provider: this.provider,
                executor: this.executor
            });
        }
        return this.picoAgent;
    }

    /**
     * Lazily gets or instantiates OfficeAgent.
     */
    getOfficeAgent(): ISpecialistAgent {
        if (!this.officeAgent) {
            this.officeAgent = new OfficeAgent({
                provider: this.provider,
                executor: this.executor
            });
        }
        return this.officeAgent;
    }

    /**
     * Sets the provider client across all managed sub-agents.
     */
    setProvider(provider: IBYOKProviderClient): void {
        this.hasCustomProvider = true;
        this.provider = provider;
        if (this.shoppeeAgent && 'setProvider' in this.shoppeeAgent) {
            (this.shoppeeAgent as any).setProvider(provider);
        }
        if (this.picoAgent && 'setProvider' in this.picoAgent) {
            (this.picoAgent as any).setProvider(provider);
        }
        if (this.officeAgent && 'setProvider' in this.officeAgent) {
            (this.officeAgent as any).setProvider(provider);
        }
    }

    /**
     * Sets the platform tool executor across all managed sub-agents.
     */
    setExecutor(executor: IToolExecutor): void {
        this.executor = executor;
        if (this.shoppeeAgent && 'setExecutor' in this.shoppeeAgent) {
            (this.shoppeeAgent as any).setExecutor(executor);
        }
        if (this.picoAgent && 'setExecutor' in this.picoAgent) {
            (this.picoAgent as any).setExecutor(executor);
        }
        if (this.officeAgent && 'setExecutor' in this.officeAgent) {
            (this.officeAgent as any).setExecutor(executor);
        }
    }

    /**
     * Current active delegation stack depth (for monitoring and tests).
     */
    getDelegationDepth(): number {
        this.pruneStaleDelegations();
        return this.activeDelegationStack.length;
    }

    /**
     * Current active delegation chain (for monitoring and tests).
     */
    getActiveDelegationStack(): string[] {
        this.pruneStaleDelegations();
        return this.activeDelegationStack.map((e: any) => (typeof e === 'string' ? e : e.specialist));
    }

    /**
     * Refreshes an auto-instantiated specialist agent with the active UI/BYOK provider & model
     * without overriding explicitly injected test/custom agents or custom providers.
     */
    private async syncAgentActiveProvider(agent: ISpecialistAgent, specialistKey: string): Promise<void> {
        if (this.hasCustomProvider || this.customAgentKeys.has(specialistKey)) {
            return;
        }
        const resolved = await resolveActiveBYOKProvider(agent.sessionNamespace);
        if (resolved?.provider && typeof (agent as any).setProvider === 'function') {
            (agent as any).setProvider(resolved.provider);
        }
        if (resolved?.model && 'model' in (agent as any)) {
            (agent as any).model = resolved.model;
        }
    }

    /**
     * Specialist Intercom & Delegation Engine (ISubAgentDispatcher implementation).
     * Routes delegation with intent guidance, circular call protection, single persistent session continuity,
     * live delta draft recording, multimodal image forwarding, and optional background execution.
     */
    private validateAndBuildDelegation(
        specialist: string,
        intent: string,
        message: string,
        caller: 'human' | 'agent' = 'agent'
    ): {
        normalizedSpecialist: SpecialistName;
        normalizedIntent: string;
        guidedMessage: string;
    } {
        const normalizedSpecialist = (specialist || '').trim().toUpperCase();
        const normalizedIntent = (intent || 'TASK').trim().toUpperCase();

        if (normalizedSpecialist === 'HARDWARE_DEBUG') {
            throw new Error(
                "HARDWARE_DEBUG is an MCP Server ('arc-debug'), not a sub-agent. Query its tools on-demand via tool_search('arc-debug') and execute via external_tool_run(server_name='arc-debug', tool_name=...), or inspect its skill at ~/.arc/skills/hardware_debug/SKILL.md."
            );
        }

        if (normalizedSpecialist === 'KNOWLEDGE' || normalizedSpecialist === 'DATACORE') {
            throw new Error(
                "KNOWLEDGE is an MCP Server ('knowledge') and documentation, not a sub-agent. Query its tools on-demand via tool_search('knowledge') and execute via external_tool_run(server_name='knowledge', tool_name=...), or read documentation files via read_file."
            );
        }

        if (!['OFFICE', 'SHOPPEE', 'PICO'].includes(normalizedSpecialist)) {
            throw new Error(
                `unknown specialist '${specialist}': valid active sub-agents are SHOPPEE, PICO, OFFICE`
            );
        }

        // Prune stale delegation frames BEFORE evaluating depth & circularity
        this.pruneStaleDelegations(600000);

        if (caller !== 'human') {
            const activeNames = this.activeDelegationStack.map((e: any) => (typeof e === 'string' ? e : e.specialist));
            const sharedNames = SubAgentDispatcher.sharedDelegationStack.map((e: any) => (typeof e === 'string' ? e : e.specialist));
            const currentDepth = Math.max(activeNames.length, sharedNames.length);
            if (currentDepth >= this.maxDelegationDepth) {
                const stack = activeNames.length >= sharedNames.length ? activeNames : sharedNames;
                throw new Error(
                    `Maximum delegation depth (${this.maxDelegationDepth}) exceeded: ${stack.join(' -> ')}`
                );
            }
            const isCircular =
                activeNames.includes(normalizedSpecialist) ||
                sharedNames.includes(normalizedSpecialist);
            if (isCircular) {
                const baseNames = activeNames.length >= sharedNames.length ? activeNames : sharedNames;
                const chain = [...baseNames, normalizedSpecialist].join(' -> ');
                throw new Error(
                    `Circular delegation detected: specialist '${normalizedSpecialist}' is already active in delegation chain: ${chain}`
                );
            }
        }

        let guidedMessage = message;
        if (caller !== 'human') {
            const roleProtocol = adaptiveSteeringManager.getAgentHandoffGuidance(
                normalizedSpecialist,
                `subagent_${normalizedSpecialist}`
            );
            const callerHeader = `[CALLER: MAIN ARC AGENT]\n[COMMUNICATION INTENT: ${normalizedIntent}]`;
            guidedMessage = roleProtocol
                ? `${callerHeader}\n${roleProtocol}\n\n${message}`
                : `${callerHeader}\n\n${message}`;
        }

        return {
            normalizedSpecialist: normalizedSpecialist as SpecialistName,
            normalizedIntent,
            guidedMessage,
        };
    }

    async callSpecialistAgent(
        specialist: 'SHOPPEE' | 'PICO' | 'OFFICE' | string,
        intent: string,
        message: string,
        history: ModelMessage[] = [],
        isAsync: boolean = false,
        images?: string[],
        signal?: AbortSignal
    ): Promise<string> {
        const { normalizedSpecialist, normalizedIntent, guidedMessage } =
            this.validateAndBuildDelegation(specialist, intent, message, 'agent');

        const agent: ISpecialistAgent = this.getAgentInstance(normalizedSpecialist);
        await this.syncAgentActiveProvider(agent, normalizedSpecialist);

        // If async execution requested, delegate to background job manager (single session + wakeup + draft)
        if (isAsync) {
            const jobTicket = await this.jobManager.spawnSubagentJob({
                agent,
                specialistName: normalizedSpecialist,
                message,
                guidedMessage,
                intent: normalizedIntent,
                isAsync: true,
                caller: 'agent',
                images,
                history,
            });
            return JSON.stringify(jobTicket);
        }

        const runWithStackFrame = async (fn: () => Promise<SpecialistTurnResult>): Promise<SpecialistTurnResult> => {
            const entry = { specialist: normalizedSpecialist, timestamp: Date.now() };
            this.activeDelegationStack.push(entry);
            SubAgentDispatcher.sharedDelegationStack.push(entry);
            try {
                return await fn();
            } finally {
                const localIdx = this.activeDelegationStack.lastIndexOf(entry);
                if (localIdx !== -1) {
                    this.activeDelegationStack.splice(localIdx, 1);
                } else {
                    const byNameIdx = this.activeDelegationStack.map(e => e.specialist).lastIndexOf(normalizedSpecialist);
                    if (byNameIdx !== -1) this.activeDelegationStack.splice(byNameIdx, 1);
                }
                const sharedIdx = SubAgentDispatcher.sharedDelegationStack.lastIndexOf(entry);
                if (sharedIdx !== -1) {
                    SubAgentDispatcher.sharedDelegationStack.splice(sharedIdx, 1);
                } else {
                    const byNameIdx = SubAgentDispatcher.sharedDelegationStack.map(e => e.specialist).lastIndexOf(normalizedSpecialist);
                    if (byNameIdx !== -1) SubAgentDispatcher.sharedDelegationStack.splice(byNameIdx, 1);
                }
            }
        };

        return executeSyncedSpecialistTurn({
            agent,
            normalizedSpecialist,
            normalizedIntent,
            message,
            guidedMessage,
            history,
            images,
            runWithStackFrame,
            getDelegationMetadata: () => ({
                depth: this.activeDelegationStack.length,
                parent: this.activeDelegationStack[this.activeDelegationStack.length - 2]?.specialist || 'MAIN',
            }),
            onProgress: this.onProgress,
            signal,
        });
    }

    /**
     * Spawns a background specialist sub-agent task asynchronously.
     */
    async spawnSpecialistJob(
        specialist: string,
        intent: string = 'TASK',
        message: string,
        caller: 'human' | 'agent' = 'agent',
        images?: string[]
    ) {
        const { normalizedSpecialist, normalizedIntent, guidedMessage } =
            this.validateAndBuildDelegation(specialist, intent, message, caller);
        const agent = this.getAgentInstance(normalizedSpecialist);
        await this.syncAgentActiveProvider(agent, normalizedSpecialist);
        return this.jobManager.spawnSubagentJob({
            agent,
            specialistName: normalizedSpecialist,
            message,
            guidedMessage,
            intent: normalizedIntent,
            isAsync: true,
            caller,
            images,
        });
    }

    /**
     * Gets status and output of a specific job by ID.
     */
    getJob(jobId: string): AgentJob | undefined {
        return this.jobManager.getJob(jobId);
    }

    /**
     * Lists background jobs with optional status filter.
     */
    listJobs(filter: 'all' | 'running' | 'completed' = 'all') {
        return this.jobManager.listJobs(filter);
    }

    /**
     * Cancels an active background job.
     */
    cancelJob(jobId: string): boolean {
        return this.jobManager.cancelJob(jobId);
    }

    async executeOrchestrationTool(toolName: string, args: Record<string, any>, signal?: AbortSignal): Promise<any> {
        return executeSubAgentOrchestrationTool(
            {
                executor: this.executor,
                jobManager: this.jobManager,
                toolBorrowingService: this.toolBorrowingService,
                callSpecialistAgent: this.callSpecialistAgent.bind(this),
                spawnSpecialistJob: this.spawnSpecialistJob.bind(this),
                getJob: this.getJob.bind(this),
                listJobs: this.listJobs.bind(this),
                cancelJob: this.cancelJob.bind(this),
                executeOrchestrationTool: this.executeOrchestrationTool.bind(this),
            },
            toolName,
            args,
            signal
        );
    }

    async searchSpecialistTools(query: string | any): Promise<any> {
        return searchSpecialistToolsHelper(this.toolBorrowingService, query);
    }

    async getSpecialistToolSchema(toolName: string): Promise<any> {
        return getSpecialistToolSchemaHelper(this.toolBorrowingService, toolName);
    }
}

export {
    MANAGE_SUBAGENTS_TOOL,
    UPDATE_PLAN_TOOL,
    CALL_SPECIALIST_AGENT_TOOL,
    SPAWN_SUBAGENT_JOB_TOOL,
    CHECK_JOB_STATUS_TOOL,
    LIST_ACTIVE_JOBS_TOOL,
    CANCEL_JOB_TOOL,
    SUBAGENT_ORCHESTRATION_TOOLS,
} from './subAgentOrchestrationTools';

let globalSubAgentDispatcherInstance: SubAgentDispatcher | null = null;

/**
 * Returns a process-wide singleton SubAgentDispatcher so background sub-agent jobs
 * spawned via `manage_subagents(action='spawn')` or `spawn_subagent_job` remain
 * accessible across subsequent `status`, `await`, `list`, and `cancel` tool calls.
 */
export function getGlobalSubAgentDispatcher(options: SubAgentDispatcherOptions = {}): SubAgentDispatcher {
    if (!globalSubAgentDispatcherInstance) {
        globalSubAgentDispatcherInstance = new SubAgentDispatcher(options);
    } else {
        if (options.executor) {
            globalSubAgentDispatcherInstance.setExecutor(options.executor);
        }
        if (options.provider) {
            globalSubAgentDispatcherInstance.setProvider(options.provider);
        }
    }
    return globalSubAgentDispatcherInstance;
}

