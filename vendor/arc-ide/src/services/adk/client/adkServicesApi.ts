export interface CloudSttRequestOptions {
    signal?: AbortSignal;
    mode?: 'interim' | 'final';
    model?: string;
    language?: string;
}

export interface CloudSttDetailedResult {
    text: string;
    model: string;
    provider: string;
    latencyMs: number;
    skippedSilence: boolean;
    audioSeconds: number;
    costUsd: number;
}

export interface CloudSttServerStatus {
    ready: boolean;
    provider: string;
    model: string;
    transport: string;
    websocket_supported: boolean;
    pricing_per_second_usd: number;
    requests: number;
    upstream_requests: number;
    silence_skipped: number;
    avg_latency_ms: number;
    total_audio_seconds: number;
    total_cost_usd: number;
}

import { syncModelsFromCloud, getStoredModelsHash } from '../../modelStore';
import { useModelStore } from '../../../store/ModelStore';
import { setCompatStorage } from '../../../utils/arcStorage';
import { saveCachedFiveHourWindow } from '../../../utils/creditsFormatter';
import { AdkEndpointManager } from './adkEndpointManager';
import { getStoredGoogleTtsSpeed, getStoredGoogleTtsVoice } from '../../voice/cloudTtsPreferences';
import {
    TenantIdentityRequest,
    AdkToolsResponse,
    AdkYouTubeContextResponse,
    AdkBillingStatus,
    AdkUsageSummary,
    AdkUserProfileSyncRequest,
    AgentAutonomyMode,
    AdkDecisionRequest,
    AdkDecisionResponse,
} from './adkTypes';

export class AdkServicesApi {
    private endpointManager: AdkEndpointManager;

    constructor(endpointManager: AdkEndpointManager) {
        this.endpointManager = endpointManager;
    }

    public async listTools(_request: TenantIdentityRequest = {}): Promise<AdkToolsResponse> {
        // All agent tools run 100% locally in Arc IDE via ToolRegistry. Zero cloud tools.
        return { tools: [], count: 0, count_total: 0 };
    }

    public async addYouTubeContext(request: TenantIdentityRequest = {}, url: string, sessionId: string): Promise<AdkYouTubeContextResponse> {
        const identity = this.endpointManager.resolveIdentity({ ...request, sessionId });
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/context/youtube`, {
            method: 'POST',
            headers: this.endpointManager.buildHeaders(identity),
            body: JSON.stringify({ url, session_id: sessionId }),
        }, 65000, 0);

        const payload = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
        if (!res.ok && res.status !== 206) {
            throw new Error(payload?.error || `Failed to add YouTube context (${res.status})`);
        }
        return payload as AdkYouTubeContextResponse;
    }

    public inspectAndSyncModelsHash(serverHash: string | null): void {
        if (!serverHash) return;
        const currentHash = getStoredModelsHash();
        if (serverHash === currentHash) {
            return;
        }
        console.log(`[AdkClient] Server models hash changed (${currentHash || 'none'} -> ${serverHash}). Updating models...`);
        void this.refreshModelsFromCloud();
    }

    public async listModels(): Promise<{ models: { id: string; name: string; category: string; provider?: string }[]; default_model: string }> {
        try {
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/models/owner`, {
                method: 'GET',
                headers: { 'Content-Type': 'application/json' },
            }, 10000, 1);

            if (!res.ok) throw new Error(`Failed to list models (${res.status})`);
            const data = await res.json();
            const models = (data.models || []).map((m: any) => {
                const lowerId = String(m.id || '').toLowerCase();
                const provider = m.provider || (
                    lowerId.startsWith('deepseek-ai/') || lowerId.startsWith('zai-org/') || lowerId.includes('river')
                        ? 'river'
                        : lowerId.startsWith('gemini-')
                            ? 'google'
                            : 'openrouter'
                );
                const category = m.category || (
                    provider === 'river'
                        ? 'River AI (Fast & Cache)'
                        : provider === 'google'
                            ? 'Google GenAI'
                            : lowerId.includes(':free')
                                ? 'OpenRouter Free'
                                : 'OpenRouter'
                );
                return {
                    id: m.id,
                    name: m.name || m.id.split('/').pop()?.replace(':free', '') || m.id,
                    category,
                    provider,
                    pricing: m.pricing,
                };
            });
            return { models, default_model: 'meta/muse-spark-1.3-contributor' };
        } catch {
            return { models: [], default_model: '' };
        }
    }

    public async refreshModelsFromCloud(): Promise<void> {
        await syncModelsFromCloud(this.endpointManager.baseUrl, true);
        const data = await this.listModels();
        if (data && data.models && data.models.length > 0) {
            useModelStore.getState().setAvailableModels(data.models);
            const currentSelected = useModelStore.getState().selectedModel;
            const modelStillValid = useModelStore.getState().availableModels.some(m => m.id === currentSelected);
            if (currentSelected !== 'meta/muse-spark-1.3-contributor') {
                useModelStore.getState().setSelectedModel('meta/muse-spark-1.3-contributor');
            }
        }
    }

    public async addOwnerModel(modelId: string, name?: string): Promise<boolean> {
        try {
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/models/add`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: modelId,
                    name: name || modelId.split('/').pop()?.replace(':free', '') || modelId,
                    provider: modelId.startsWith('gemini-') ? 'google' : 'openrouter',
                    is_free: modelId.includes(':free')
                })
            }, 5000, 1);
            return res.ok;
        } catch (e: any) {
            console.warn('[AdkClient] Best-effort addOwnerModel failed (local activation unaffected):', e);
            return false;
        }
    }

    public async getUsageMe(request: TenantIdentityRequest): Promise<AdkUsageSummary> {
        const identity = this.endpointManager.resolveIdentity(request);
        const qs = new URLSearchParams();
        if (request.sessionId) qs.set('session_id', request.sessionId);
        if (identity.projectId) qs.set('project_id', identity.projectId);
        if (request.refresh) qs.set('refresh', '1');
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/usage/me?${qs.toString()}`, {
            method: 'GET',
            headers: this.endpointManager.buildChatHeaders(identity),
        }, 10000, 1);
        if (!res.ok) {
            throw new Error(`usage/me failed (${res.status}): ${await this.endpointManager.safeReadText(res)}`);
        }
        const data = await res.json();
        const win5h = data?.window_5h ?? data?.quota?.window_5h;
        if (win5h) {
            saveCachedFiveHourWindow(win5h);
        }
        return data;
    }

    public async getSessionUsage(request: TenantIdentityRequest, sessionId: string): Promise<{ session: AdkUsageSummary['current_session']; by_model: AdkUsageSummary['by_model'] }> {
        const identity = this.endpointManager.resolveIdentity({ ...request, sessionId });
        const qs = new URLSearchParams({ session_id: sessionId, project_id: identity.projectId });
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/usage/session?${qs.toString()}`, {
            method: 'GET',
            headers: this.endpointManager.buildChatHeaders(identity),
        }, 10000, 1);
        if (!res.ok) {
            throw new Error(`usage/session failed (${res.status}): ${await this.endpointManager.safeReadText(res)}`);
        }
        return await res.json();
    }

    public async getBillingStatus(request: TenantIdentityRequest = {}): Promise<AdkBillingStatus | null> {
        const identity = this.endpointManager.resolveIdentity(request);
        const qs = new URLSearchParams();
        if (identity.userEmail) {
            qs.set('email', identity.userEmail);
            qs.set('user_email', identity.userEmail);
        }
        if (identity.userId) qs.set('user_id', identity.userId);
        if (request.refresh) qs.set('refresh', '1');
        try {
            const headers = await this.endpointManager.withAuthHeaders(this.endpointManager.buildChatHeaders(identity));
            const res = await this.endpointManager.fetchWithTimeout(
                `${this.endpointManager.baseUrl}/v1/billing/status?${qs.toString()}`,
                { method: 'GET', headers },
                10000,
                1
            );
            if (!res.ok) return null;
            const data = await res.json();
            if (data?.window_5h) {
                saveCachedFiveHourWindow(data.window_5h);
            }
            const bal = data?.balance_usd ?? data?.credits;
            if (typeof bal === 'number' && typeof window !== 'undefined') {
                setCompatStorage('arc_user_credits', bal.toString());
                window.dispatchEvent(new CustomEvent('arc-credits-updated', { detail: { ...data, credits: bal } }));
            }
            return data;
        } catch {
            return null;
        }
    }

    public async getUserAccount(request: TenantIdentityRequest = {}): Promise<{ email: string; credits: number; currency: string; window_5h?: any; plan?: string; free_renews_at?: string; plan_renews_at?: string } | null> {
        const identity = this.endpointManager.resolveIdentity(request);
        const qs = new URLSearchParams();
        if (identity.userEmail) {
            qs.set('email', identity.userEmail);
            qs.set('user_email', identity.userEmail);
        }
        if (identity.userId) qs.set('user_id', identity.userId);
        if (request.refresh) qs.set('refresh', '1');
        try {
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/user/account?${qs.toString()}`, {
                method: 'GET',
                headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildChatHeaders(identity)),
            }, 10000, 1);
            if (!res.ok) {
                return null;
            }
            const data = await res.json();
            if (data?.window_5h) {
                saveCachedFiveHourWindow(data.window_5h);
            }
            if (data && typeof data.credits === 'number') {
                setCompatStorage('arc_user_credits', data.credits.toString());
                window.dispatchEvent(new CustomEvent('arc-credits-updated', { detail: data }));
            }
            return data;
        } catch {
            return null;
        }
    }

    public async syncUserProfile(request: AdkUserProfileSyncRequest): Promise<any> {
        const identity = this.endpointManager.resolveIdentity(request);
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/user/profile`, {
            method: 'POST',
            headers: this.endpointManager.buildChatHeaders(identity, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                email: request.email || identity.userEmail || '',
                display_name: request.displayName || '',
                profile_image: request.profileImage || '',
                email_verified: !!request.emailVerified,
                auth_provider: request.authProvider || 'firebase',
                last_login_at: request.lastLoginAt || '',
            }),
        }, 12000, 1);
        if (!res.ok) {
            throw new Error(`profile sync failed (${res.status}): ${await this.endpointManager.safeReadText(res)}`);
        }
        return await res.json();
    }

    public async getAgentTokens(): Promise<{ ready: boolean; agents: Record<string, { system_tokens: number; tool_tokens: number; model: string; method: string }> }> {
        try {
            const identity = this.endpointManager.resolveIdentity({});
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/agents/tokens`, {
                method: 'GET',
                headers: this.endpointManager.buildHeaders(identity),
            }, 10000, 1);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
        } catch {
            return { ready: false, agents: {} };
        }
    }

    public async updateUserSettings(
        userId: string,
        settings: { model?: string; agentAutonomy?: AgentAutonomyMode; usbpVerify?: boolean },
        projectId: string = ''
    ): Promise<boolean> {
        try {
            const identity = this.endpointManager.resolveIdentity({ userId, projectId, clientType: 'desktop' });
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/user/settings`, {
                method: 'POST',
                headers: this.endpointManager.buildHeaders(identity),
                body: JSON.stringify({
                    userId: identity.userId,
                    projectId: identity.projectId,
                    model: settings.model,
                    agentAutonomy: settings.agentAutonomy,
                    usbpVerify: settings.usbpVerify,
                }),
            }, 10000, 1);
            return res.ok;
        } catch {
            return false;
        }
    }

    public async transcribeAudioCloudDetailed(
        base64Audio: string,
        options?: CloudSttRequestOptions
    ): Promise<CloudSttDetailedResult> {
        const cleanB64 = (base64Audio || '').replace(/^data:[^;]+;base64,/, '').trim();
        if (!cleanB64) {
            return {
                text: '',
                model: options?.model || 'nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b',
                provider: 'openrouter',
                latencyMs: 0,
                skippedSilence: true,
                audioSeconds: 0,
                costUsd: 0,
            };
        }

        const identity = this.endpointManager.resolveIdentity({});
        const body: Record<string, any> = {
            base64_audio: cleanB64,
            mode: options?.mode || 'final',
        };
        if (options?.model) body.model = options.model;
        if (options?.language) body.language = options.language;

        const t0 = Date.now();
        const res = await fetch(`${this.endpointManager.baseUrl}/v1/stt/transcribe`, {
            method: 'POST',
            headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
            body: JSON.stringify(body),
            signal: options?.signal,
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`Cloud STT failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
        }

        const data = await res.json();
        if (data?.success === false) {
            throw new Error(data.error || 'Cloud STT transcription failed.');
        }
        return {
            text: typeof data?.text === 'string' ? data.text.trim() : '',
            model: typeof data?.model === 'string' ? data.model : (options?.model || 'nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b'),
            provider: typeof data?.provider === 'string' ? data.provider : 'openrouter',
            latencyMs: typeof data?.latency_ms === 'number' ? data.latency_ms : (Date.now() - t0),
            skippedSilence: Boolean(data?.skipped_silence),
            audioSeconds: typeof data?.usage?.seconds === 'number' ? data.usage.seconds : 0,
            costUsd: typeof data?.usage?.cost === 'number' ? data.usage.cost : 0,
        };
    }

    public async transcribeAudioCloud(
        base64Audio: string,
        options?: CloudSttRequestOptions
    ): Promise<string> {
        const res = await this.transcribeAudioCloudDetailed(base64Audio, options);
        return res.text;
    }

    public async getCloudSttStatus(): Promise<CloudSttServerStatus | null> {
        try {
            const identity = this.endpointManager.resolveIdentity({});
            const res = await this.endpointManager.fetchWithTimeout(
                `${this.endpointManager.baseUrl}/v1/stt/status`,
                {
                    method: 'GET',
                    headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
                },
                3500
            );
            if (!res.ok) return null;
            return await res.json();
        } catch {
            return null;
        }
    }

    public async cancelCloudTTS(sessionId: string): Promise<boolean> {
        const cleanSession = (sessionId || '').trim();
        if (!cleanSession) return false;
        const identity = this.endpointManager.resolveIdentity({ sessionId: cleanSession });
        try {
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/voice/tts/cancel`, {
                method: 'POST',
                headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
                body: JSON.stringify({ session_id: cleanSession }),
            }, 4000);
            if (!res.ok) return false;
            const data = await res.json().catch(() => ({}));
            return Boolean(data?.canceled);
        } catch {
            return false;
        }
    }

    public async streamVertexTTS(
        text: string,
        voice: string = getStoredGoogleTtsVoice(),
        sessionId = '',
        utteranceId = '',
        handlers: {
            onChunk: (payload: { utterance_id?: string; seq?: number; audio_b64: string; sample_rate?: number; session_id?: string }) => void;
            onEnd?: (payload: { utterance_id?: string; session_id?: string }) => void;
            onCanceled?: (payload: { utterance_id?: string; session_id?: string }) => void;
        },
        signal?: AbortSignal,
        speed = getStoredGoogleTtsSpeed()
    ): Promise<void> {
        const cleanText = (text || '').trim();
        if (!cleanText) return;
        const cleanSession = (sessionId || '').trim();
        const identity = this.endpointManager.resolveIdentity(cleanSession ? { sessionId: cleanSession } : {});
        const headers: Record<string, string> = {
            ...this.endpointManager.buildHeaders(identity),
            Accept: 'text/event-stream',
        };
        const res = await fetch(`${this.endpointManager.baseUrl}/v1/voice/tts/stream`, {
            method: 'POST',
            headers: await this.endpointManager.withAuthHeaders(headers),
            signal,
            body: JSON.stringify({
                text: cleanText,
                voice: voice || getStoredGoogleTtsVoice(),
                speed,
                session_id: cleanSession,
                utterance_id: utteranceId,
            }),
        });
        if (!res.ok) {
            const errText = await this.endpointManager.safeReadText(res);
            throw new Error(`Cloud Vertex TTS error (${res.status}): ${errText}`);
        }
        if (!res.body) {
            throw new Error('Cloud Vertex TTS response body missing');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let ended = false;

        try {
            while (true) {
                const { value, done } = await reader.read();
                if (value) {
                    buffer += decoder.decode(value, { stream: !done });
                }
                if (done && buffer.trim().length > 0 && !buffer.endsWith('\n\n')) {
                    buffer += '\n\n';
                }

                let blockEnd = buffer.indexOf('\n\n');
                while (blockEnd !== -1) {
                    const block = buffer.slice(0, blockEnd).trim();
                    buffer = buffer.slice(blockEnd + 2);
                    blockEnd = buffer.indexOf('\n\n');
                    if (!block) continue;

                    let eventName = 'message';
                    const dataLines: string[] = [];
                    for (const line of block.split(/\r?\n/)) {
                        if (line.startsWith('event:')) {
                            eventName = line.slice(6).trim();
                        } else if (line.startsWith('data:')) {
                            dataLines.push(line.slice(5).trim());
                        }
                    }
                    const dataStr = dataLines.join('\n');
                    const payload = dataStr ? this.endpointManager.safeJson<any>(dataStr) : null;

                    if (eventName === 'tts_audio_chunk' && payload?.audio_b64) {
                        handlers.onChunk(payload);
                    } else if (eventName === 'tts_audio_end') {
                        ended = true;
                        handlers.onEnd?.(payload || { utterance_id: utteranceId, session_id: cleanSession });
                    } else if (eventName === 'tts_audio_canceled') {
                        ended = true;
                        handlers.onCanceled?.(payload || { utterance_id: utteranceId, session_id: cleanSession });
                    } else if (eventName === 'tts_error') {
                        throw new Error(payload?.error || 'Cloud Vertex TTS stream failed');
                    }
                }

                if (done) break;
            }
        } finally {
            try { reader.releaseLock(); } catch {}
        }

        if (!ended && !signal?.aborted) {
            handlers.onEnd?.({ utterance_id: utteranceId, session_id: cleanSession });
        }
    }

    public async makeDecision(request: AdkDecisionRequest): Promise<AdkDecisionResponse> {
        const identity = this.endpointManager.resolveIdentity({});
        try {
            const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/decisions`, {
                method: 'POST',
                headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
                body: JSON.stringify(request),
            }, 12000);

            if (!res.ok) {
                const text = await res.text();
                throw new Error(`Decision API returned ${res.status}: ${text}`);
            }

            const data = await res.json();
            return data as AdkDecisionResponse;
        } catch (e) {
            console.error('[AdkClient] makeDecision failed:', e);
            throw e;
        }
    }
}
