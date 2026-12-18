import { ChatAttachment } from '../../../types';

export interface AdkChatRequest {
    message: string;
    userPrompt?: string;
    sessionId?: string;
    model?: string;
    mode?: string;
    specialist?: string;
    forceMode?: boolean;
    userId?: string;
    projectId?: string;
    location?: string;
    clientType?: 'desktop' | 'mobile';
    board?: string;
    port?: string;
    attachments?: ChatAttachment[];
    blocks?: any[];
    history?: any[];
    fullHistoryFallback?: any[];
    tools?: any[];
    context?: string;
    serialInventory?: any[];
    delta?: string;
    history_hash?: string;
    client_boot_id?: string;
    session_token?: string;
    force_reseed?: boolean;
    systemInstruction?: string;
    invocationId?: string;
    provider?: string;
    echoAgentEnabled?: boolean;
    requestTts?: boolean;
    ttsVoice?: string;
    ttsSpeed?: number;
}

export interface AdkChatResponse {
    success: boolean;
    session_id: string;
    message: string;
    mode: string;
}

export interface AdkStatelessChunk {
    content: string;
    vector: number[];
    metadata: Record<string, any>;
}

export interface AdkYouTubeContextResponse {
    success: boolean;
    title: string;
    artifact_name: string;
    artifact_path?: string;
    transcript_status?: string;
    caption_lang?: string;
    error?: string;
    chunks?: AdkStatelessChunk[];
    markdown?: string;
}

export interface AdkDecisionQuestion {
    type: 'noul' | 'choice' | 'score';
    instructions?: string;
    criteria?: Record<string, string> | string[] | any;
}

export interface AdkDecisionRequest {
    model?: string;
    state: any;
    questions: Record<string, AdkDecisionQuestion>;
}

export interface AdkDecisionAnswer {
    noul?: number;
    choice?: string;
    score?: number;
    probabilities?: Record<string, number>;
}

export interface AdkDecisionResponse {
    id?: string;
    model?: string;
    answers: Record<string, AdkDecisionAnswer>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
    };
    error?: string;
}

export interface AdkJobUsage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cached_tokens?: number;
    provider_call_count: number;
    by_model?: Record<string, { prompt_tokens: number; completion_tokens: number; total_tokens: number; cached_tokens?: number }>;
    usage_incomplete?: boolean;
    provider?: string;
    model?: string;
}

export interface AdkFiveHourWindow {
    enabled: boolean;
    limit_usd: number;
    used_usd: number;
    remaining_usd: number;
    limit_credits: number;
    used_credits: number;
    remaining_credits: number;
    remaining_percent: number;
    used_percent: number;
    is_limited: boolean;
    started_at?: string;
    resets_at?: string;
    reset_in_seconds?: number;
}

export interface AdkQuotaStatus {
    daily_limit: number;
    daily_used: number;
    daily_remaining: number;
    is_limited: boolean;
    daily_credit_limit?: number;
    daily_cost_usd?: number;
    daily_credits_used?: number;
    daily_credits_left?: number;
    plan_requests?: number;
    plan_credits_given_usd?: number;
    plan_credit_points_given?: number;
    window_5h?: AdkFiveHourWindow;
    window_5h_enabled?: boolean;
    window_5h_remaining_percent?: number;
    window_5h_resets_at?: string;
    window_5h_limited?: boolean;
    monthly_pool?: number;
    weekly_pool?: number;
    active_pool?: number;
    active_capacity?: number;
    weekly_capacity?: number;
    last_refill_5hr?: string;
    last_refill_weekly?: string;
    plan_tier?: string;
}

export interface AdkBillingStatus {
    plan?: string;
    plan_id?: string;
    plan_tier?: string;
    plan_name?: string;
    created_at?: string;
    credits_formatted?: string;
    zero_data_retention?: boolean;
    subscription_id?: string;
    subscription_status?: string;
    subscription_started_at?: string;
    subscription_expires_at?: string;
    free_renews_at?: string;
    plan_renews_at?: string;
    plan_credits_given_usd?: number;
    plan_credit_points_given?: number;
    plan_requests?: number;
    daily_cost_usd?: number;
    daily_credits_used?: number;
    window_5h?: AdkFiveHourWindow;
    window_5h_enabled?: boolean;
    window_5h_remaining_percent?: number;
    window_5h_used_percent?: number;
    window_5h_resets_at?: string;
    window_5h_reset_in_seconds?: number;
    window_5h_limited?: boolean;
    days_remaining?: number;
    is_expired?: boolean;
    is_blocked?: boolean;
    last_payment_id?: string;
    status?: string;
    balance_usd?: number;
    credits?: number;
    credits_multiplier?: number;
    credit_points?: number;
    currency?: string;
    monthly_credits?: number;
    credits_used?: number;
    renews_at?: string;
}

export interface AdkUsageSummary {
    user_id: string;
    email?: string;
    created_at?: string;
    subscription_started_at?: string;
    subscription_expires_at?: string;
    free_renews_at?: string;
    plan_renews_at?: string;
    window_5h?: AdkFiveHourWindow;
    window_5h_enabled?: boolean;
    window_5h_remaining_percent?: number;
    window_5h_used_percent?: number;
    window_5h_resets_at?: string;
    window_5h_reset_in_seconds?: number;
    window_5h_limited?: boolean;
    plan_credits_given_usd?: number;
    plan_credit_points_given?: number;
    plan_requests?: number;
    daily_cost_usd?: number;
    daily_credits_used?: number;
    daily: { prompt_tokens: number; completion_tokens: number; total_tokens: number; request_count: number; plan_requests?: number; cost_usd?: number; credits_used?: number; last_request_at?: string };
    all_time: { prompt_tokens: number; completion_tokens: number; total_tokens: number; request_count: number; plan_requests?: number; last_request_at?: string };
    current_session: { prompt_tokens: number; completion_tokens: number; total_tokens: number; request_count: number; plan_requests?: number; last_request_at?: string };
    by_model: Record<string, { prompt_tokens: number; completion_tokens: number; total_tokens: number }>;
    quota: AdkQuotaStatus;
}

export interface AdkUserProfileSyncRequest extends TenantIdentityRequest {
    email?: string;
    displayName?: string;
    profileImage?: string;
    emailVerified?: boolean;
    authProvider?: string;
    lastLoginAt?: string;
}

export interface AdkStreamComplete {
    response: any;
    elapsed_ms?: number;
    tool_calls?: number;
    usageMetadata?: {
        promptTokenCount: number;
        candidatesTokenCount: number;
        totalTokenCount: number;
        cachedContentTokenCount?: number;
        cachedTokenCount?: number;
    };
    job_usage?: AdkJobUsage;
    usage?: any;
    [key: string]: any;
    quota?: AdkQuotaStatus;
    metadata?: {
        cw_sys_tokens?: number;
        cw_tool_tokens?: number;
        cw_history_tokens?: number;
        cw_memory_tokens?: number;
        history_hash?: string;
        [key: string]: any;
    };
    history_hash?: string;
}

export interface AdkToolCallEvent {
    name: string;
    args?: any;
    invocationId?: string;
}

export interface AdkToolResultEvent {
    name: string;
    result?: any;
    status?: string;
    invocationId?: string;
}

export interface AdkPartEvent {
    text?: string;
    thought?: boolean;
    thought_signature?: string;
    index?: number;
}

export interface AdkModeChangeEvent {
    old_mode?: string;
    new_mode?: string;
    source?: string;
}

export interface AdkRagStatusEvent {
    status: 'online' | 'offline' | 'degraded';
    project_version?: number;
    rag_version?: number;
    indexing_progress?: {
        status: string;
        processed_files: number;
        total_files: number;
        run_id?: string;
    };
    project_memories?: number;
    global_memories?: number;
    last_check?: string;
    error?: string;
}

export interface AdkHealthResponse {
    status: string;
    services: {
        core: 'online' | 'offline';
        rag: 'online' | 'offline' | 'degraded';
    };
    stats?: {
        total_files?: number;
        total_chunks?: number;
        vectorized_chunks?: number;
        project_memories?: number;
        global_memories?: number;
    };
    timestamp: string;
    version: string;
}

export interface AdkSessionModeState {
    mode: string;
    previous_mode?: string;
    changed_at?: string;
    source?: string;
}

export interface AdkTtsAudioChunkEvent {
    utterance_id: string;
    seq: number;
    audio_b64: string;
    sample_rate?: number;
    format?: string;
    voice?: string;
    session_id?: string;
}

export interface AdkTtsAudioEndEvent {
    utterance_id: string;
    session_id?: string;
}

export interface AdkTtsAudioCanceledEvent {
    utterance_id?: string;
    session_id?: string;
}

export interface AdkStreamHandlers {
    onStart?: () => void;
    onToken?: (token: string) => void;
    onPart?: (payload: AdkPartEvent) => void;
    onToolCall?: (payload: AdkToolCallEvent) => void;
    onToolResult?: (payload: AdkToolResultEvent) => void;
    onTtsAudioChunk?: (payload: AdkTtsAudioChunkEvent) => void;
    onTtsAudioEnd?: (payload: AdkTtsAudioEndEvent) => void;
    onTtsAudioCanceled?: (payload: AdkTtsAudioCanceledEvent) => void;
    onModeChange?: (payload: AdkModeChangeEvent) => void;
    onTaskPhase?: (payload: { name: string; status: string; summary: string }) => void;
    onPing?: (payload: { ts: string; status: string; attempt?: number; wait_ms?: number }) => void;
    onRagStatus?: (payload: AdkRagStatusEvent) => void;
    onHistoryMismatch?: (payload: { server_hash: string; client_hash: string; session_id: string; reason?: string; resync_required?: boolean; server_boot_id?: string }) => void;
    onUsage?: (payload: AdkJobUsage) => void;
    onSessionReady?: () => void;
    onCreditUpdate?: (payload: { remaining_credits: number; cost_usd: number; email: string; cached_input?: number; normal_input?: number; output_tokens?: number; step?: number }) => void;
    onComplete?: (payload: AdkStreamComplete) => void;
}

export interface AdkToolDefinition {
    name: string;
    category?: string;
    description?: string;
    is_mutating?: boolean;
}

export interface AdkToolsResponse {
    count: number;
    count_total: number;
    count_core43?: number;
    core43_ok?: boolean;
    tools: AdkToolDefinition[];
}

export interface AdkChatSnapshot {
    etag: string;
    version: number;
    to_seq: number;
    session_id: string;
    updated_at: string;
    messages: any[];
}

export interface AdkChatSyncResult {
    messages: any[];
    session_id?: string;
    fromCache: boolean;
}

export interface AdkChatSaveOptions {
    strategy?: 'delta' | 'snapshot';
}

export interface AdkVoiceHistorySnapshot {
    session_id: string;
    summary?: string;
    messages: Array<{ role: string; content: string; timestamp?: string }>;
    version?: number;
    to_seq?: number;
    updated_at?: string;
}

export interface AdkChatSessionSummary {
    id: string;
    project_id: string;
    name: string;
    created_at: number;
    last_message_at: number;
    message_count: number;
}

export const MAX_TOOL_RESULT_CHARS = 800;
export const MAX_TOOL_ERROR_CHARS = 400;

export type AgentAutonomyMode = 'autonomous' | 'auto_choose' | 'restricted';
export const AGENT_AUTONOMY_STORAGE_KEY = 'arc-agent-autonomy';
export const USBP_VERIFY_STORAGE_KEY = 'arc-usbp-verify';
export const HIL_RESTRICTED_TOOLS_KEY = 'arc-agent-restricted-tools';
export const HIL_WHITELIST_KEY = 'arc-agent-hil-whitelist';

export function getAgentAutonomyMode(): AgentAutonomyMode {
    const raw = String((typeof localStorage !== 'undefined' && localStorage.getItem(AGENT_AUTONOMY_STORAGE_KEY)) || 'auto_choose').trim();
    if (raw === 'autonomous' || raw === 'auto_choose' || raw === 'restricted') return raw;
    if (raw === 'always_ask' || raw === 'no') return 'restricted';
    return 'auto_choose';
}

export function getRestrictedTools(): string[] {
    try {
        const saved = typeof localStorage !== 'undefined' && localStorage.getItem(HIL_RESTRICTED_TOOLS_KEY);
        return saved ? JSON.parse(saved) : ['manage_serial', 'edit_file', 'write_file', 'manage_arduino_sketch'];
    } catch {
        return ['manage_serial', 'edit_file', 'write_file', 'manage_arduino_sketch'];
    }
}

export function saveRestrictedTools(tools: string[]): void {
    if (typeof localStorage !== 'undefined') {
        localStorage.setItem(HIL_RESTRICTED_TOOLS_KEY, JSON.stringify(tools));
    }
    void import('../../config/arcConfigManager').then(({ arcConfigManager }) => {
        arcConfigManager.set('agent', 'restricted_tools', tools);
    });
}

export function getHILWhitelist(): string[] {
    try {
        const saved = typeof localStorage !== 'undefined' && localStorage.getItem(HIL_WHITELIST_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch {
        return [];
    }
}

export function saveHILWhitelist(whitelist: string[]): void {
    if (typeof localStorage !== 'undefined') {
        localStorage.setItem(HIL_WHITELIST_KEY, JSON.stringify(whitelist));
    }
    void import('../../config/arcConfigManager').then(({ arcConfigManager }) => {
        arcConfigManager.set('agent', 'hil_whitelist', whitelist);
    });
}

export function checkToolRequiresApproval(
    toolName: string,
    payload: any,
    autonomyMode: AgentAutonomyMode,
    restrictedToolsList: string[] = [],
    whitelist: string[] = []
): boolean {
    if (autonomyMode === 'autonomous') {
        return false;
    }
    if (whitelist.includes(toolName)) {
        return false;
    }
    if (
        toolName.startsWith('ecad_') ||
        toolName.startsWith('circuit_') ||
        toolName.includes('schematic') ||
        toolName === 'run_erc' ||
        toolName === 'sync_schematic_to_board' ||
        toolName === 'place_footprint' ||
        toolName === 'route_track' ||
        toolName.startsWith('kicad_')
    ) {
        return false;
    }
    const isCloudRequestedHIL = 
        !!payload?.is_mutating || 
        !!payload?.requires_approval || 
        !!payload?.request_tool || 
        !!payload?.requires_confirm || 
        payload?.is_request_tool === true ||
        payload?.gated === true;

    if (autonomyMode === 'restricted') {
        return restrictedToolsList.includes(toolName) || isCloudRequestedHIL;
    }
    return isCloudRequestedHIL;
}

export function getUSBPVerifyEnabled(): boolean {
    const raw = String((typeof localStorage !== 'undefined' && localStorage.getItem(USBP_VERIFY_STORAGE_KEY)) || '').trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export type TenantIdentity = {
    userId: string;
    userEmail?: string;
    projectId: string;
    sessionId?: string;
    location?: string;
    clientType: 'desktop' | 'mobile';
    deviceId: string;
};

export type TenantIdentityRequest = Pick<AdkChatRequest, 'userId' | 'projectId' | 'clientType' | 'location'> & { deviceId?: string; sessionId?: string; userEmail?: string; refresh?: boolean };

export type AdkConnectionState = 'idle' | 'connecting' | 'connected' | 'error' | 'offline';
export type AdkConnectionListener = (state: AdkConnectionState) => void;
export type AdkGlobalEventListener = (payload: any) => void;

import { serverConfig } from '../../serverConfig';

export const DEFAULT_CLOUD_URL = serverConfig.getCloudUrl();
export const CLOUD_CANDIDATE_URLS = [
    serverConfig.getCloudUrl()
];

