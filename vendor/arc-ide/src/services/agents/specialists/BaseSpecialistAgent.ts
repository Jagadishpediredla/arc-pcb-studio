/**
 * BaseSpecialistAgent — Abstract Base Class for Domain Specialist Personas
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Implements ISpecialistAgent with:
 * - Direct execution via local AgentRuntimeLoop (0ms tool execution latency)
 * - Cloud inference routing by default (CloudFallbackAdapter)
 * - Full lifecycle hooks (beforeModelCallback, afterToolCallback, postCompletionHook)
 * - Incremental delta sync for KV session cache optimization and zero-bloat state synchronization
 */

import {
    ISpecialistAgent,
    AgentLifecycleHooks,
    ToolDefinition,
    ModelMessage,
    SpecialistTurnResult,
    AgentProgressEvent,
    IBYOKProviderClient,
    IToolExecutor,
    DeltaSyncUpdate,
    BeforeModelCallbackContext,
    AfterToolCallbackContext,
    ToolExecutionOutcome,
    ChatCompletionRequest,
    ChatCompletionResponse
} from '../types';
import { withRequiredToolTitleParameters } from '../../tools/toolTitleSchema';

export interface SpecialistAgentConfig {
    provider?: IBYOKProviderClient;
    executor?: IToolExecutor;
    hooks?: AgentLifecycleHooks;
    model?: string;
    maxLoops?: number;
    maxToolCalls?: number;
    signal?: AbortSignal;
}

/**
 * Explicit unconfigured provider guard — prevents silent fallback to CloudFallbackAdapter
 * when a specialist is executed without an injected live BYOK provider.
 */
class UnconfiguredProviderClient implements IBYOKProviderClient {
    readonly providerName = 'UnconfiguredProvider';

    async chatCompletion(_request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
        throw new Error('Specialist agent executed without an injected IBYOKProviderClient. Configure or inject a real provider.');
    }
}

/**
 * Explicit unconfigured tool executor guard — prevents fake mock_executed/success responses
 * when a specialist attempts to execute a tool without an injected platform executor.
 */
class UnconfiguredToolExecutor implements IToolExecutor {
    private registeredTools: Set<string>;

    constructor(initialTools: string[] = []) {
        this.registeredTools = new Set(initialTools);
    }

    async executeTool(toolName: string, _args: Record<string, any>): Promise<string | Record<string, any>> {
        throw new Error(`Specialist tool '${toolName}' cannot run: no IToolExecutor was injected.`);
    }

    hasTool(toolName: string): boolean {
        return this.registeredTools.has(toolName);
    }

    getAvailableTools(): string[] {
        return Array.from(this.registeredTools);
    }
}

export abstract class BaseSpecialistAgent implements ISpecialistAgent {
    abstract readonly name: string;
    abstract readonly sessionNamespace: string;

    protected provider: IBYOKProviderClient;
    protected executor: IToolExecutor;
    readonly hooks?: AgentLifecycleHooks;
    protected model?: string;
    protected maxLoops?: number;
    protected maxToolCalls?: number;
    protected signal?: AbortSignal;

    // Incremental Delta Sync Tracking
    protected committedHistoryLength: number = 0;
    protected lastTurnDeltas: ModelMessage[] = [];
    protected turnCounter: number = 0;

    constructor(config: SpecialistAgentConfig = {}) {
        this.provider = config.provider || new UnconfiguredProviderClient();
        this.executor = config.executor || new UnconfiguredToolExecutor();
        this.hooks = config.hooks;
        this.model = config.model;
        this.maxLoops = config.maxLoops;
        this.maxToolCalls = config.maxToolCalls;
        this.signal = config.signal;
    }

    /**
     * Returns the specialist's full system prompt.
     */
    abstract getSystemPrompt(): string;

    /**
     * Returns all registered tool definitions for this specialist.
     */
    abstract getToolDefinitions(): ToolDefinition[];

    /**
     * Helper to list the names of all registered tools.
     */
    getRegisteredToolNames(): string[] {
        return this.getToolDefinitions().map((t) => t.name);
    }

    /**
     * Gets the active tool definitions passed to the LLM model during a turn.
     * Subclasses may override to partition tools (e.g. schematic default + MCP gateway).
     */
    protected getActiveTurnTools(): ToolDefinition[] {
        return this.getToolDefinitions();
    }

    /**
     * Updates the provider client (e.g. updating active BYOK provider or model).
     */
    setProvider(provider: IBYOKProviderClient): void {
        this.provider = provider;
    }

    /**
     * Updates the tool executor (e.g. injecting desktop or mobile platform executor).
     */
    setExecutor(executor: IToolExecutor): void {
        this.executor = executor;
    }

    /**
     * Executes an autonomous multi-turn turn using the unified AgentRuntimeLoop.
     */
    async runTurn(
        userMessage: string,
        history: ModelMessage[] = [],
        onProgress?: (event: AgentProgressEvent) => void,
        attachments: Array<{ content?: string; path?: string; mimeType?: string; name?: string }> = [],
        options?: { signal?: AbortSignal }
    ): Promise<SpecialistTurnResult> {
        const externalSignal = options?.signal;
        const effectiveSignal = (this.signal && externalSignal && typeof (AbortSignal as any).any === 'function')
            ? (AbortSignal as any).any([this.signal, externalSignal]) as AbortSignal
            : (externalSignal || this.signal);
        if (effectiveSignal?.aborted) {
            return {
                response: '',
                toolCallsExecuted: 0,
                status: 'error',
                turnHistory: history,
                error: 'Turn aborted',
            };
        }
        this.turnCounter++;
        const initialHistoryLength = history.length;

        // Compose lifecycle hooks
        const composedBeforeModel = async (ctx: BeforeModelCallbackContext) => {
            if (this.hooks?.beforeModelCallback) {
                return await this.hooks.beforeModelCallback(ctx);
            }
        };

        const composedAfterTool = async (ctx: AfterToolCallbackContext): Promise<ToolExecutionOutcome | void> => {
            if (this.hooks?.afterToolCallback) {
                return await this.hooks.afterToolCallback(ctx);
            }
        };

        const composedPostCompletion = async (result: SpecialistTurnResult): Promise<void> => {
            if (this.hooks?.postCompletionHook) {
                await this.hooks.postCompletionHook(result);
            }
        };

        // Create runtime loop with specialist settings
        const dynamicLoopMod = await import('../core/AgentRuntimeLoop');
        const AgentRuntimeLoop = dynamicLoopMod.AgentRuntimeLoop || (dynamicLoopMod as any).default;

        // Dynamically inject isolated specialist skills catalog into system prompt
        let effectiveSystemPrompt = this.getSystemPrompt();
        try {
            const agentId = this.sessionNamespace.replace(/^arc-/, '').toLowerCase();
            const { skillsService } = await import('../../skills/skillsService');
            const projectPath = attachments?.find((a: any) => a?.path && !a?.mimeType)?.path;
            const skillsInstructions = await skillsService.getSkillsInstructionsBlock(projectPath, agentId);
            if (skillsInstructions) {
                effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n<important_system_information>\n${skillsInstructions}\n</important_system_information>`;
            }

            // If Pico ECAD Specialist, attach filtered firmware code context
            if (agentId === 'pico') {
                const { buildPicoFirmwareContextBlock } = await import('./picoFirmwareContext');
                const firmwareBlock = buildPicoFirmwareContextBlock(projectPath);
                if (firmwareBlock) {
                    effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${firmwareBlock}`;
                }
            }
        } catch (err) {
            console.warn(`[${this.name}] Failed to load specialist skills/firmware instructions:`, err);
        }

        const loop = new AgentRuntimeLoop(this.provider, this.executor, {
            agentName: this.name,
            sessionNamespace: this.sessionNamespace,
            systemPrompt: effectiveSystemPrompt,
            model: this.model,
            maxLoops: this.maxLoops,
            maxToolCalls: this.maxToolCalls,
            signal: effectiveSignal,
            beforeModelCallback: composedBeforeModel,
            afterToolCallback: composedAfterTool,
            postCompletionHook: composedPostCompletion,
            onProgress
        });

        const tools = withRequiredToolTitleParameters(this.getActiveTurnTools());
        let effectiveUserMessage = userMessage;
        try {
            const agentId = this.sessionNamespace.replace(/^arc-/, '').toLowerCase();
            if (agentId === 'pico' && !effectiveUserMessage.startsWith('System Context:\n')) {
                const { computePicoSystemContextDelta } = await import('../../../components/Chat/pipeline/deltaContextBuilder');
                const { buildCompactPicoLifecycleBlock } = await import('./pico/picoLifecycleState');
                const isInitialTurn = initialHistoryLength === 0 || this.turnCounter <= 1;
                const picoDelta = computePicoSystemContextDelta(`subagent_${this.sessionNamespace}`, isInitialTurn);
                const lifecycleBlock = buildCompactPicoLifecycleBlock();
                const contextParts = [lifecycleBlock, picoDelta].map((s) => s.trim()).filter(Boolean);
                if (contextParts.length > 0) {
                    effectiveUserMessage = `System Context:\n${contextParts.join('\n\n')}\n\nUser Message:\n${effectiveUserMessage}`;
                }
            }
        } catch (ctxErr) {
            console.warn(`[${this.name}] Failed to build System Context delta block:`, ctxErr);
        }
        const result = await loop.executeTurn(effectiveUserMessage, history, tools, attachments);

        // Compute Incremental Deltas for KV Cache Sync
        const newDeltas = result.newDeltas || (
            result.turnHistory.length > initialHistoryLength
                ? result.turnHistory.slice(initialHistoryLength)
                : []
        );

        this.lastTurnDeltas = newDeltas;
        this.committedHistoryLength = result.turnHistory.length;

        return {
            ...result,
            newDeltas
        };
    }

    /**
     * Incremental Delta Sync: returns the latest delta update since last turn.
     * Used by cloud session synchronization to maintain KV cache affinity without sending full history.
     */
    getDeltaSyncUpdate(): DeltaSyncUpdate {
        return {
            sessionNamespace: this.sessionNamespace,
            turnIndex: this.turnCounter,
            addedMessages: [...this.lastTurnDeltas],
            newDeltas: [...this.lastTurnDeltas],
            lastCommittedIndex: this.committedHistoryLength,
            timestamp: Date.now()
        };
    }

    /**
     * Resets incremental delta sync state (e.g. upon starting a new session).
     */
    resetDeltaSync(): void {
        this.committedHistoryLength = 0;
        this.lastTurnDeltas = [];
        this.turnCounter = 0;
    }
}
