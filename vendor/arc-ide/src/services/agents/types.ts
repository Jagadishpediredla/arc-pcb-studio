/**
 * Shared Type Definitions for Arc Multi-Agent Engine
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs (fetch, crypto.randomUUID).
 * ZERO Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 */

// ============================================================================
// 1. Host Platform Abstraction Interfaces
// ============================================================================

/**
 * Decouples agent tool execution from Electron IPC / Tauri / React Native native bridges.
 * Desktop injects local tool executor; Mobile injects Expo/React Native tool executor.
 */
export interface IToolExecutor {
    executeTool(toolName: string, args: Record<string, any>, options?: { signal?: AbortSignal }): Promise<string | Record<string, any>>;
    hasTool(toolName: string): boolean;
    getAvailableTools(): string[];
}

/**
 * Key-value storage abstraction for session persistence, user preferences, and token quotas.
 */
export interface IPlatformStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
}

// ============================================================================
// 2. Universal Message & Tool Schema Definitions
// ============================================================================

export interface ModelToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string; // JSON encoded string
    };
}

export type MessageContentPart =
    | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
    | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ModelMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content?: string | MessageContentPart[];
    tool_calls?: ModelToolCall[];
    tool_call_id?: string;
    name?: string;
    /** Optional thought reasoning content for thinking models (e.g. Gemini 2.5 / DeepSeek V3/R1) */
    thought?: string;
    thought_signature?: string;
}

export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, any>; // Standard JSON Schema (type: "object", properties, required)
    metadata?: {
        category?: string;
        mutating?: boolean;
        parallelSafe?: boolean;
        isMcp?: boolean;
        mcpServer?: string;
        isSkill?: boolean;
        skillId?: string;
        [key: string]: any;
    };
}

// ============================================================================
// 3. BYOK Provider Interfaces & Model Streaming
// ============================================================================

export type ProviderType =
    | 'gemini'
    | 'openrouter'
    | 'river'
    | 'tokenharbor'
    | 'flm'
    | 'ollama'
    | 'lmstudio'
    | 'arccloud_fallback'
    | 'custom';

export interface TokenUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens?: number;
}

export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface ChatCompletionOptions {
    model: string;
    messages: ModelMessage[];
    tools?: ToolDefinition[];
    temperature?: number;
    maxTokens?: number;
    reasoningEffort?: ReasoningEffort;
    sessionNamespace?: string;
    signal?: AbortSignal;
    onToken?: (token: string) => void;
    onThought?: (thought: string) => void;
}

export type ChatCompletionRequest = ChatCompletionOptions;

export interface ChatCompletionResponse {
    message: ModelMessage;
    finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
    usage?: TokenUsage;
    rawResponse?: any;
}

export interface IBYOKProviderClient {
    readonly providerName: string;
    readonly providerType?: ProviderType;
    chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse>;
}

export interface BYOKProviderConfig {
    provider: ProviderType;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    headers?: Record<string, string>;
    extraOptions?: Record<string, any>;
}

// ============================================================================
// 4. Specialist Agent & Intercom Contracts
// ============================================================================

export type PlanStepStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanItem {
    step: string;
    status: PlanStepStatus;
}

export interface UpdatePlanArgs {
    explanation?: string;
    plan: PlanItem[];
}

export interface AgentProgressEvent {
    type: 'agent_start' | 'progress' | 'tool_call' | 'tool_result' | 'token' | 'completed' | 'warning' | 'error' | 'plan_update';
    agentName: string;
    timestamp: number;
    message?: string;
    toolName?: string;
    toolArgs?: Record<string, any>;
    toolResult?: any;
    attempt?: number;
    metadata?: Record<string, any>;
}

export interface SpecialistTurnResult {
    response: string;
    toolCallsExecuted: number;
    status: 'completed' | 'max_loops' | 'error';
    turnHistory: ModelMessage[];
    error?: string;
    usage?: TokenUsage;
    newDeltas?: ModelMessage[];
    didCompact?: boolean;
    compactionMeta?: {
        archivePath?: string;
        archivedMessageCount?: number;
        originalTokens?: number;
        compressedTokens?: number;
        checkpointText?: string;
    };
}

export interface StopHookContext {
    sessionNamespace: string;
    conversationHistory: ModelMessage[];
    lastResponse: string;
    toolCallsExecuted: number;
}

export interface StopHookResult {
    isDone: boolean;
    nudgeMessage?: string;
}

export interface IStopHook {
    readonly name: string;
    check(context: StopHookContext): Promise<StopHookResult> | StopHookResult;
}

export type StopHook = IStopHook;

export interface AgentLifecycleHooks {
    beforeModelCallback?: BeforeModelCallback;
    afterToolCallback?: AfterToolCallback;
    postCompletionHook?: PostCompletionHook;
    stopHooks?: IStopHook[];
}

export interface ISpecialistAgent {
    readonly name: string;
    readonly sessionNamespace: string;
    getSystemPrompt(): string;
    getToolDefinitions(): ToolDefinition[];
    readonly hooks?: AgentLifecycleHooks;
    runTurn(
        userMessage: string,
        history: ModelMessage[],
        onProgress?: (event: AgentProgressEvent) => void,
        attachments?: Array<{ content?: string; path?: string; mimeType?: string; name?: string }>,
        options?: { signal?: AbortSignal }
    ): Promise<SpecialistTurnResult>;
}

export interface ISubAgentDispatcher {
    callSpecialistAgent(
        specialist: 'SHOPPEE' | 'PICO' | 'OFFICE' | string,
        intent: string,
        message: string,
        history?: ModelMessage[],
        isAsync?: boolean,
        images?: string[],
        signal?: AbortSignal
    ): Promise<string | Record<string, any>>;
    searchSpecialistTools(query: string): Promise<ToolDefinition[]>;
    getSpecialistToolSchema(toolName: string): Promise<ToolDefinition | null>;
}

// ============================================================================
// 5. Tool Outcome Normalization & Heals
// ============================================================================

export type ToolErrorCode =
    | 'tool_not_implemented_client'
    | 'file_not_found'
    | 'timeout'
    | 'permission_denied'
    | 'invalid_arguments'
    | 'tool_error';

export interface ToolExecutionOutcome {
    success: boolean;
    errorCode?: ToolErrorCode | string;
    message: string;
    retryable: boolean;
    nextActionHint?: string;
    shouldYield?: boolean;
    data?: Record<string, any>;
    rawResult?: any;
    status?: 'success' | 'error';
    error?: string;
    rawOutput?: string;
    isRetryableError?: boolean;
    toolName?: string;
}

// ============================================================================
// 6. Runtime Lifecycle Hooks & Loop Configuration
// ============================================================================

export interface BeforeModelCallbackContext {
    messages: ModelMessage[];
    tools: ToolDefinition[];
    turnIndex: number;
    attempt: number;
    sessionNamespace?: string;
    isNewUserTurn?: boolean;
}

export type BeforeModelCallback = (
    context: BeforeModelCallbackContext
) => Promise<{ messages?: ModelMessage[]; tools?: ToolDefinition[] } | void>;

export interface AfterToolCallbackContext {
    toolName: string;
    args: Record<string, any>;
    rawResult: any;
    outcome: ToolExecutionOutcome;
    turnIndex: number;
    callIndex: number;
}

export type AfterToolCallback = (
    context: AfterToolCallbackContext
) => Promise<ToolExecutionOutcome | void>;

export type PostCompletionHook = (result: SpecialistTurnResult) => Promise<void>;

export interface ExtractedEntities {
    boards: string[];
    sensors: string[];
    pins: string[];
    libraries: string[];
    errors: string[];
    decisions: string[];
    files: string[];
}

export interface CompactionResult {
    success: boolean;
    compressedHistory: ModelMessage[];
    originalTokens: number;
    compressedTokens: number;
    compressionRatio: number;
    didCompress: boolean;
    error?: string;
}

export interface AgentRuntimeLoopOptions {
    agentName?: string;
    sessionNamespace?: string;
    projectRoot?: string;
    projectId?: string;
    systemPrompt?: string;
    model?: string;
    maxLoops?: number;                    // Default: 30
    maxToolCalls?: number;                // Default: 100
    repeatWarnAt?: number;                // Default: 2
    maxRepeatedCalls?: number;            // Default: 3
    maxOutputTokensRecoveryCount?: number;// Default: 3
    tokenPruneThreshold?: number;         // Default: 32000
    tokenCompactThreshold?: number;       // Default: 200000 (One-shot compaction at 200k tokens)
    softTokenCompactThreshold?: number;   // Default: 185000 (Soft trigger at 185k tokens)
    compactRecentTokenBudget?: number;    // Default: 20000 (Retain recent turns up to ~20k tokens)
    autoCompactionEnabled?: boolean;      // Default: true
    reasoningEffort?: ReasoningEffort;    // Default: undefined (model default or 'medium')
    maxOutputChars?: number;              // Default: 32000 (Codex output truncation parity)
    beforeModelCallback?: BeforeModelCallback;
    afterToolCallback?: AfterToolCallback;
    postCompletionHook?: PostCompletionHook;
    stopHooks?: IStopHook[];
    onProgress?: (event: AgentProgressEvent) => void;
    onToken?: (token: string) => void;
    onThought?: (thought: string) => void;
    signal?: AbortSignal;
}

// ============================================================================
// 7. Turn Classification & Attachment Metadata
// ============================================================================

export type TurnClass = 'SIMPLE_CHAT' | 'PROJECT_CHAT' | 'WORKFLOW';

export interface AttachmentMeta {
    name: string;
    mimeType: string;
    size?: number;
    content?: string;
}

// ============================================================================
// 7. Incremental Delta Sync & KV Cache Optimization
// ============================================================================

export interface DeltaSyncUpdate {
    sessionNamespace: string;
    turnIndex: number;
    addedMessages: ModelMessage[];
    newDeltas: ModelMessage[];
    lastCommittedIndex: number;
    timestamp: number;
}

// ============================================================================
// 8. MCP & Skill Mapping Types
// ============================================================================

export interface MCPToolMapping {
    serverName: string;
    originalToolName: string;
    exposedToolName: string;
    description: string;
    parameters: Record<string, any>;
}

export interface SkillDefinition {
    id: string;
    name: string;
    description: string;
    instructions: string;
    tools: string[];
    parameters?: Record<string, any>;
    metadata?: Record<string, any>;
}
