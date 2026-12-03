/**
 * ADK Engine Client
 * Cloud-first client for v1 APIs with tenant headers and unified chat sync.
 * Modularized into focused sub-modules under ./client/
 */

import { setCompatStorage } from '../../utils/arcStorage';
import { AdkEndpointManager } from './client/adkEndpointManager';
import { AdkSocketManager } from './client/adkSocketManager';
import { AdkToolHandler } from './client/adkToolHandler';
import { AdkCloudStreamer } from './client/adkCloudStreamer';
import type { AdkLocalStreamer } from './client/adkLocalStreamer';
import { AdkHistorySync } from './client/adkHistorySync';
import { AdkServicesApi } from './client/adkServicesApi';
import {
    AdkChatRequest,
    AdkChatResponse,
    AdkStreamHandlers,
    AdkStreamComplete,
    AdkConnectionState,
    AdkConnectionListener,
    AdkGlobalEventListener,
    TenantIdentity,
    TenantIdentityRequest,
    AdkHealthResponse,
    AdkToolsResponse,
    AdkYouTubeContextResponse,
    AdkChatSyncResult,
    AdkChatSaveOptions,
    AdkVoiceHistorySnapshot,
    AdkChatSessionSummary,
    AdkSessionModeState,
    AdkBillingStatus,
    AdkUsageSummary,
    AdkUserProfileSyncRequest,
    AgentAutonomyMode,
    AdkDecisionRequest,
    AdkDecisionResponse,
    DEFAULT_CLOUD_URL,
    CLOUD_CANDIDATE_URLS,
    getUSBPVerifyEnabled,
} from './client/adkTypes';

export * from './client/adkTypes';

export class AdkClient {
    public static readonly DEFAULT_CLOUD_URL = DEFAULT_CLOUD_URL;
    public static readonly CLOUD_CANDIDATE_URLS = CLOUD_CANDIDATE_URLS;

    public endpointManager: AdkEndpointManager;
    public socketManager: AdkSocketManager;
    public toolHandler: AdkToolHandler;
    public cloudStreamer: AdkCloudStreamer;
    private localStreamerInstance: AdkLocalStreamer | null = null;
    private localStreamerPromise: Promise<AdkLocalStreamer> | null = null;
    public historySync: AdkHistorySync;
    public servicesApi: AdkServicesApi;

    public static get defaultEngineMode(): 'local' | 'cloud' {
        return AdkEndpointManager.defaultEngineMode;
    }

    public get deviceId(): string {
        return this.endpointManager.deviceId;
    }

    public get engineMode(): 'local' | 'cloud' {
        return this.endpointManager.engineMode;
    }

    public get baseUrl(): string {
        return this.endpointManager.baseUrl;
    }

    public get currentConnectionState(): AdkConnectionState {
        return this.socketManager.currentConnectionState;
    }

    constructor(port: number = 8080) {
        this.endpointManager = new AdkEndpointManager(port);
        this.socketManager = new AdkSocketManager(this.endpointManager);
        this.toolHandler = new AdkToolHandler(this.endpointManager, (hash) => this.servicesApi?.inspectAndSyncModelsHash(hash));
        this.cloudStreamer = new AdkCloudStreamer(this.endpointManager, this.socketManager, this.toolHandler, (hash) => this.servicesApi?.inspectAndSyncModelsHash(hash));
        this.historySync = new AdkHistorySync(this.endpointManager);
        this.servicesApi = new AdkServicesApi(this.endpointManager);

        // --- GLOBAL TOOL SERVER ---
        // Register global listener for tool execution requests.
        this.socketManager.onEvent('tool_call_request', (payload) => this.toolHandler.handleToolCallRequest(payload));
    }

    public isPendingHIL(invocationId: string): boolean {
        return this.toolHandler.isPendingHIL(invocationId);
    }

    public async getFirebaseIdToken(): Promise<string> {
        return this.endpointManager.getFirebaseIdToken();
    }

    public resolveHILCall(invocationId: string, choice: 'approve' | 'reject' | 'always_approve'): boolean {
        return this.toolHandler.resolveHILCall(invocationId, choice);
    }

    public async autoDiscoverActiveEndpoint(): Promise<string> {
        return this.endpointManager.autoDiscoverActiveEndpoint();
    }

    public isCloudBackend(): boolean {
        return this.endpointManager.isCloudBackend();
    }

    public addConnectionListener(listener: AdkConnectionListener): () => void {
        return this.socketManager.addConnectionListener(listener);
    }

    public onConnectionStateChange(listener: AdkConnectionListener): () => void {
        return this.socketManager.onConnectionStateChange(listener);
    }

    public onEvent(eventType: string, listener: AdkGlobalEventListener): () => void {
        return this.socketManager.onEvent(eventType, listener);
    }

    public sendSystemEvent(event: string, payload: any = {}): boolean {
        return this.socketManager.sendSystemEvent(event, payload);
    }

    public isCompanionActive(): boolean {
        return this.socketManager.isCompanionActive();
    }

    public sendCompanionFrame(type: string, payload: any = {}): boolean {
        return this.socketManager.sendCompanionFrame(type, payload);
    }

    public async connectCompanionStream(streamId: string, identity?: TenantIdentity): Promise<boolean> {
        return this.socketManager.connectCompanionStream(streamId, identity);
    }

    public closeCompanionStream(streamId?: string, reason?: string): void {
        this.socketManager.closeCompanionStream(streamId, reason);
    }

    public async notifyDesktopCompanionStream(streamId: string, projectId: string, sessionId: string): Promise<boolean> {
        return this.socketManager.notifyDesktopCompanionStream(streamId, projectId, sessionId);
    }

    public disconnectGlobalEvents(): void {
        this.socketManager.disconnectGlobalEvents();
    }

    public async connectGlobalEvents(force: boolean = false): Promise<void> {
        return this.socketManager.connectGlobalEvents(force);
    }

    public async reconnect(): Promise<void> {
        return this.socketManager.reconnect(async () => {
            await this.servicesApi.refreshModelsFromCloud();
        });
    }

    public async healthCheck(): Promise<AdkHealthResponse | null> {
        if (this.isCloudBackend()) {
            const isOnline = typeof navigator === 'undefined' || navigator.onLine;
            if (isOnline) {
                return {
                    status: 'healthy',
                    version: '1.7.16',
                    timestamp: new Date().toISOString(),
                    services: { core: 'online', rag: 'online' }
                };
            }
            return null;
        }

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 2500);
            const res = await fetch(`${this.baseUrl}/health`, { signal: controller.signal });
            clearTimeout(timeoutId);
            this.inspectAndSyncModelsHash(res.headers.get('x-models-hash'));
            if (res.ok) {
                return await res.json();
            }
        } catch {
            // Silent probe
        }
        return null;
    }

    public async chat(request: AdkChatRequest, signal?: AbortSignal): Promise<AdkChatResponse> {
        const identity = this.endpointManager.resolveIdentity(request);
        const res = await fetch(`${this.baseUrl}/v1/chat`, {
            method: 'POST',
            headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
            signal,
            body: JSON.stringify({
                message: request.message,
                session_id: request.sessionId,
                user_id: identity.userId,
                user_email: identity.userEmail || '',
                project_id: identity.projectId,
                model: request.model,
                mode: request.mode,
                force_mode: request.forceMode ?? false,
                location: request.location,
                board: request.board,
                port: request.port,
                attachments: request.attachments || [],
                blocks: request.blocks || [],
                context: request.context || '',
                serial_inventory: request.serialInventory || [],
                usbp_verify: getUSBPVerifyEnabled(),
            }),
        });

        this.inspectAndSyncModelsHash(res.headers.get('x-models-hash'));

        if (!res.ok) {
            const errorText = await this.endpointManager.safeReadText(res);
            throw new Error(`Arc Server (${res.status}): ${errorText}`);
        }

        const data = await res.json();
        if (data && typeof data.remaining_credits === 'number') {
            setCompatStorage('arc_user_credits', data.remaining_credits.toString());
            window.dispatchEvent(new CustomEvent('arc-credits-updated', { detail: data }));
        }
        return data;
    }

    private async getLocalStreamer(): Promise<AdkLocalStreamer> {
        if (this.localStreamerInstance) {
            return this.localStreamerInstance;
        }
        if (!this.localStreamerPromise) {
            this.localStreamerPromise = import('./client/adkLocalStreamer').then(({ AdkLocalStreamer }) => {
                const instance = new AdkLocalStreamer(this.endpointManager, this.socketManager, this.cloudStreamer);
                this.localStreamerInstance = instance;
                return instance;
            });
        }
        return this.localStreamerPromise;
    }

    public async streamChat(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        const localStreamer = await this.getLocalStreamer();
        return localStreamer.streamChat(request, handlers, signal);
    }

    public async executeCloudChatStream(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        invocationId: string,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        return this.cloudStreamer.executeCloudChatStream(request, handlers, invocationId, signal);
    }

    public async executeLocalFlmChat(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        invocationId: string,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        const localStreamer = await this.getLocalStreamer();
        if (typeof (localStreamer as any).executeLocalFlmChat === 'function') {
            return (localStreamer as any).executeLocalFlmChat(request, handlers, invocationId, signal);
        }
        return localStreamer.executeLocalAgentLoop(request, handlers, invocationId, signal);
    }

    public async executeLocalAgentLoop(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        invocationId: string,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        const localStreamer = await this.getLocalStreamer();
        return localStreamer.executeLocalAgentLoop(request, handlers, invocationId, signal);
    }

    public async listTools(request: TenantIdentityRequest = {}): Promise<AdkToolsResponse> {
        return this.servicesApi.listTools(request);
    }

    public async addYouTubeContext(request: TenantIdentityRequest = {}, url: string, sessionId: string): Promise<AdkYouTubeContextResponse> {
        return this.servicesApi.addYouTubeContext(request, url, sessionId);
    }

    public inspectAndSyncModelsHash(serverHash: string | null): void {
        this.servicesApi.inspectAndSyncModelsHash(serverHash);
    }

    public async listModels(): Promise<{ models: { id: string; name: string; category: string; provider?: string }[]; default_model: string }> {
        return this.servicesApi.listModels();
    }

    public async refreshModelsFromCloud(): Promise<void> {
        return this.servicesApi.refreshModelsFromCloud();
    }

    public async addOwnerModel(modelId: string, name?: string): Promise<boolean> {
        return this.servicesApi.addOwnerModel(modelId, name);
    }

    public async getUsageMe(request: TenantIdentityRequest): Promise<AdkUsageSummary> {
        return this.servicesApi.getUsageMe(request);
    }

    public async getSessionUsage(request: TenantIdentityRequest, sessionId: string): Promise<{ session: AdkUsageSummary['current_session']; by_model: AdkUsageSummary['by_model'] }> {
        return this.servicesApi.getSessionUsage(request, sessionId);
    }

    public async getBillingStatus(request: TenantIdentityRequest = {}): Promise<AdkBillingStatus | null> {
        return this.servicesApi.getBillingStatus(request);
    }

    public async getUserAccount(request: TenantIdentityRequest = {}): Promise<{ email: string; credits: number; currency: string } | null> {
        return this.servicesApi.getUserAccount(request);
    }

    public async syncUserProfile(request: AdkUserProfileSyncRequest): Promise<any> {
        return this.servicesApi.syncUserProfile(request);
    }

    public async getAgentTokens(): Promise<{ ready: boolean; agents: Record<string, { system_tokens: number; tool_tokens: number; model: string; method: string }> }> {
        return this.servicesApi.getAgentTokens();
    }

    public async updateUserSettings(
        userId: string,
        settings: { model?: string; agentAutonomy?: AgentAutonomyMode; usbpVerify?: boolean },
        projectId: string = ''
    ): Promise<boolean> {
        return this.servicesApi.updateUserSettings(userId, settings, projectId);
    }

    public async transcribeAudioCloud(
        base64Audio: string,
        options?: { signal?: AbortSignal; mode?: 'interim' | 'final'; model?: string; language?: string }
    ): Promise<string> {
        return this.servicesApi.transcribeAudioCloud(base64Audio, options);
    }

    public async transcribeAudioCloudDetailed(
        base64Audio: string,
        options?: { signal?: AbortSignal; mode?: 'interim' | 'final'; model?: string; language?: string }
    ) {
        return this.servicesApi.transcribeAudioCloudDetailed(base64Audio, options);
    }

    public async getCloudSttStatus() {
        return this.servicesApi.getCloudSttStatus();
    }

    public async cancelCloudTTS(sessionId: string): Promise<boolean> {
        return this.servicesApi.cancelCloudTTS(sessionId);
    }

    public async streamVertexTTS(
        text: string,
        voice?: string,
        sessionId = '',
        utteranceId = '',
        handlers: {
            onChunk: (payload: { utterance_id?: string; seq?: number; audio_b64: string; sample_rate?: number; session_id?: string }) => void;
            onEnd?: (payload: { utterance_id?: string; session_id?: string }) => void;
            onCanceled?: (payload: { utterance_id?: string; session_id?: string }) => void;
        } = { onChunk: () => {} },
        signal?: AbortSignal,
        speed?: number
    ): Promise<void> {
        return this.servicesApi.streamVertexTTS(text, voice, sessionId, utteranceId, handlers, signal, speed);
    }

    public async makeDecision(request: AdkDecisionRequest): Promise<AdkDecisionResponse> {
        return this.servicesApi.makeDecision(request);
    }

    public async loadChatHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkChatSyncResult> {
        return this.historySync.loadChatHistory(request, sessionId);
    }

    public async fetchChatChanges(request: TenantIdentityRequest = {}, sinceSeq: number, limit: number = 200, sessionId?: string): Promise<any | null> {
        return this.historySync.fetchChatChanges(request, sinceSeq, limit, sessionId);
    }

    public async syncChatChanges(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkChatSyncResult> {
        return this.historySync.syncChatChanges(request, sessionId);
    }

    public async saveChatHistory(
        request: TenantIdentityRequest = {},
        messages: any[],
        sessionId?: string,
        options: AdkChatSaveOptions = {}
    ): Promise<boolean> {
        return this.historySync.saveChatHistory(request, messages, sessionId, options);
    }

    public async loadVoiceHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkVoiceHistorySnapshot> {
        return this.historySync.loadVoiceHistory(request, sessionId);
    }

    public async saveVoiceHistory(request: TenantIdentityRequest = {}, snapshot: AdkVoiceHistorySnapshot, sessionId?: string): Promise<boolean> {
        return this.historySync.saveVoiceHistory(request, snapshot, sessionId);
    }

    public async clearVoiceHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<boolean> {
        return this.historySync.clearVoiceHistory(request, sessionId);
    }

    public async listVoiceSessions(request: TenantIdentityRequest = {}): Promise<string[]> {
        return this.historySync.listVoiceSessions(request);
    }

    public async listChatSessions(request: TenantIdentityRequest = {}): Promise<AdkChatSessionSummary[]> {
        return this.historySync.listChatSessions(request);
    }

    public async createChatSession(request: TenantIdentityRequest = {}, sessionId: string, name: string): Promise<boolean> {
        return this.historySync.createChatSession(request, sessionId, name);
    }

    public async setSessionMode(request: TenantIdentityRequest = {}, sessionId: string, mode: string): Promise<AdkSessionModeState | null> {
        return this.historySync.setSessionMode(request, sessionId, mode);
    }

    public async deleteChatSession(request: TenantIdentityRequest = {}, sessionId: string): Promise<boolean> {
        return this.historySync.deleteChatSession(request, sessionId);
    }

    public async deleteSingleMessage(request: TenantIdentityRequest = {}, messageId: string, sessionId?: string): Promise<boolean> {
        return this.historySync.deleteSingleMessage(request, messageId, sessionId);
    }

    public async clearChatHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<boolean> {
        return this.historySync.clearChatHistory(request, sessionId);
    }

    public async deleteProject(request: TenantIdentityRequest = {}, projectId?: string): Promise<boolean> {
        return this.historySync.deleteProject(request, projectId);
    }

    public async injectMessage(sessionId: string, message: string): Promise<boolean> {
        return this.historySync.injectMessage(sessionId, message);
    }

    public async submitToolResult(request: TenantIdentityRequest, invocationId: string, result: string, error?: string, toolName?: string): Promise<boolean> {
        return this.toolHandler.submitToolResult(request, invocationId, result, error, toolName);
    }
}

export const adkClient = new AdkClient();
