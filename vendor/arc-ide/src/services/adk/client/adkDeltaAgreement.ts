import { setCompatStorage } from '../../../utils/arcStorage';
import { cloudAudioPlayer } from '../../voice/cloudAudioPlayer';
import { isEchoAgentActive, isEchoSpeakerMuted } from '../../voice/echoContextBuilder';
import { ToolRegistry } from '../../tools/toolRegistry';
import { AdkEndpointManager } from './adkEndpointManager';
import { AdkSocketManager } from './adkSocketManager';
import { AdkToolHandler } from './adkToolHandler';
import { AdkStreamComplete, AdkStreamHandlers } from './adkTypes';

export interface AdkDeltaSessionState {
    historyHash?: string;
    serverBootId?: string;
    sessionToken?: string;
    historySeq?: number;
    updatedAtMs: number;
}

const MAX_DELTA_SESSIONS = 256;

class AdkDeltaAgreementStore {
    private sessions = new Map<string, AdkDeltaSessionState>();
    private lastKnownServerBootId?: string;

    private setBounded(sessionId: string, state: AdkDeltaSessionState): void {
        if (this.sessions.has(sessionId)) {
            this.sessions.delete(sessionId);
        }
        this.sessions.set(sessionId, state);
        while (this.sessions.size > MAX_DELTA_SESSIONS) {
            const oldestKey = this.sessions.keys().next().value;
            if (oldestKey === undefined) break;
            this.sessions.delete(oldestKey);
        }
    }

    public get(sessionId?: string): AdkDeltaSessionState | undefined {
        if (!sessionId) return undefined;
        return this.sessions.get(sessionId);
    }

    public getServerBootId(): string | undefined {
        return this.lastKnownServerBootId;
    }

    public updateFromHeaders(sessionId: string | undefined, headers: Headers): void {
        const bootId = headers.get('x-server-boot-id') || headers.get('X-Server-Boot-ID') || undefined;
        const historyHash = headers.get('x-history-hash') || headers.get('X-History-Hash') || undefined;
        const sessionToken = headers.get('x-session-token') || headers.get('X-Session-Token') || undefined;

        if (bootId && this.lastKnownServerBootId && this.lastKnownServerBootId !== bootId) {
            for (const [sid, state] of this.sessions.entries()) {
                this.sessions.set(sid, {
                    ...state,
                    historyHash: undefined,
                    serverBootId: bootId,
                    updatedAtMs: Date.now(),
                });
            }
        }
        if (bootId) {
            this.lastKnownServerBootId = bootId;
        }
        if (!sessionId) return;

        const prev = this.sessions.get(sessionId);
        this.setBounded(sessionId, {
            historyHash: historyHash || prev?.historyHash,
            serverBootId: bootId || prev?.serverBootId || this.lastKnownServerBootId,
            sessionToken: sessionToken || prev?.sessionToken,
            historySeq: prev?.historySeq,
            updatedAtMs: Date.now(),
        });
    }

    public updateFromStartEvent(sessionId: string | undefined, payload: any): void {
        if (!payload || typeof payload !== 'object') return;
        const bootId = payload.server_boot_id ? String(payload.server_boot_id) : undefined;
        if (bootId) {
            this.lastKnownServerBootId = bootId;
        }
        if (!sessionId) return;
        const prev = this.sessions.get(sessionId);
        this.setBounded(sessionId, {
            historyHash: payload.history_hash ? String(payload.history_hash) : prev?.historyHash,
            serverBootId: bootId || prev?.serverBootId || this.lastKnownServerBootId,
            sessionToken: payload.session_token ? String(payload.session_token) : prev?.sessionToken,
            historySeq: typeof payload.history_seq === 'number' ? payload.history_seq : prev?.historySeq,
            updatedAtMs: Date.now(),
        });
    }

    public updateFromComplete(sessionId: string | undefined, payload: AdkStreamComplete | null): void {
        if (!sessionId || !payload) return;
        const prev = this.sessions.get(sessionId);
        const historyHash = payload.history_hash || payload.metadata?.history_hash || prev?.historyHash;
        const bootId = (payload as any).server_boot_id || prev?.serverBootId || this.lastKnownServerBootId;
        const sessionToken = (payload as any).session_token || prev?.sessionToken;
        const historySeq = typeof (payload as any).history_seq === 'number' ? (payload as any).history_seq : prev?.historySeq;

        if (bootId) {
            this.lastKnownServerBootId = String(bootId);
        }

        this.setBounded(sessionId, {
            historyHash: historyHash ? String(historyHash) : undefined,
            serverBootId: bootId ? String(bootId) : undefined,
            sessionToken: sessionToken ? String(sessionToken) : undefined,
            historySeq,
            updatedAtMs: Date.now(),
        });
    }

    public invalidate(sessionId: string | undefined, newServerBootId?: string): void {
        if (newServerBootId) {
            this.lastKnownServerBootId = newServerBootId;
        }
        if (!sessionId) return;
        const prev = this.sessions.get(sessionId);
        this.setBounded(sessionId, {
            historyHash: undefined,
            serverBootId: newServerBootId || prev?.serverBootId || this.lastKnownServerBootId,
            sessionToken: prev?.sessionToken,
            historySeq: undefined,
            updatedAtMs: Date.now(),
        });
    }
}

export const adkDeltaStore = new AdkDeltaAgreementStore();

export function parseRetryAfterMs(res: Response, errorText: string): number {
    if (errorText) {
        try {
            const parsed = JSON.parse(errorText);
            const ms = Number(parsed?.retry_after_ms ?? parsed?.error?.retry_after_ms ?? 0);
            if (!isNaN(ms) && ms > 0) {
                return ms;
            }
        } catch {
            // Ignore non-JSON error text
        }
    }
    const retryAfterHeader = res.headers.get('Retry-After');
    if (retryAfterHeader) {
        const num = Number(retryAfterHeader);
        if (!isNaN(num) && num > 0) {
            return num < 60 ? Math.round(num * 1000) : Math.round(num);
        }
    }
    return 0;
}

export function buildCloudToolSchemas(rawTools: any[] | undefined, echoEnabled: boolean): any[] {
    const toolsMap = ToolRegistry.getTools();
    const result: any[] = [];
    const seen = new Set<string>();

    const appendByName = (name: string) => {
        if (!name || seen.has(name)) return;
        const reg = toolsMap.get(name as any);
        if (!reg) return;
        seen.add(name);
        result.push({
            type: 'function',
            function: {
                name: reg.toolName,
                description: reg.description,
                parameters: reg.inputSchema || { type: 'object', properties: {} },
            },
        });
    };

    for (const item of rawTools || []) {
        if (typeof item === 'string') {
            appendByName(item);
        } else if (item && typeof item === 'object') {
            const name = item.function?.name || item.name;
            if (name && !seen.has(name)) {
                seen.add(name);
                result.push(item);
            }
        }
    }

    if (echoEnabled && !seen.has('voice_response')) {
        appendByName('voice_response');
        if (!seen.has('voice_response')) {
            result.push({
                type: 'function',
                function: {
                    name: 'voice_response',
                    description: 'Speak an ultra-short 1-sentence voice reply (5 to 15 words max, under 90 characters) aloud to the user. Call AT MOST ONCE per user turn, only AFTER finishing any needed file reads or tool calls.',
                    parameters: {
                        type: 'object',
                        properties: {
                            message: { type: 'string', description: 'Ultra-short spoken message: MAXIMUM 1 short sentence (5 to 15 words, under 90 characters, never 2 lines).' },
                        },
                        required: ['message'],
                    },
                },
            });
        }
    }
    return result;
}

export function awaitSocketInvocationSettlement(
    socketManager: AdkSocketManager,
    toolHandler: AdkToolHandler,
    sessionId: string | undefined,
    invocationId: string,
    handlers: AdkStreamHandlers,
    signal?: AbortSignal
): Promise<AdkStreamComplete> {
    return new Promise<AdkStreamComplete>((resolve, reject) => {
        let settled = false;
        let timeout: any = null;
        const unsubscribers: Array<() => void> = [];

        const cleanup = () => {
            if (timeout) clearTimeout(timeout);
            unsubscribers.forEach((fn) => {
                try { fn(); } catch { }
            });
        };

        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            cleanup();
            fn();
        };

        const resetTimeout = (ms: number = 300000) => {
            if (settled) return;
            if (timeout) clearTimeout(timeout);
            timeout = setTimeout(() => {
                finish(() => reject(new Error(`Arc Server stream terminated before completion (${invocationId})`)));
            }, ms);
        };

        const onAbort = () => finish(() => reject(new DOMException('Aborted', 'AbortError')));
        if (signal) {
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
            unsubscribers.push(() => signal.removeEventListener('abort', onAbort));
        }

        resetTimeout(300000);

        unsubscribers.push(socketManager.onEvent('tool:call', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            resetTimeout(300000);
            const toolCall = toolHandler.extractGlobalToolCall(payload);
            if (!toolCall) return;
            try { handlers.onToolCall?.(toolCall); } catch (e) { console.error('global onToolCall error:', e); }
            try { handlers.onPing?.({ ts: new Date().toISOString(), status: 'executing_tools' }); } catch (e) { console.error('global onPing error:', e); }
        }));

        unsubscribers.push(socketManager.onEvent('tool_call_request', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            resetTimeout(300000);
            try { handlers.onPing?.({ ts: new Date().toISOString(), status: 'executing_tools' }); } catch (e) { console.error('global onPing error:', e); }
        }));

        unsubscribers.push(socketManager.onEvent('tool:result', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            resetTimeout(300000);
            const toolResult = toolHandler.extractGlobalToolResult(payload);
            if (!toolResult) return;
            try { handlers.onToolResult?.(toolResult); } catch (e) { console.error('global onToolResult error:', e); }
            try { handlers.onPing?.({ ts: new Date().toISOString(), status: 'executing_tools' }); } catch (e) { console.error('global onPing error:', e); }
        }));

        unsubscribers.push(socketManager.onEvent('progress', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            resetTimeout(300000);
            const text = toolHandler.extractEventText(payload);
            if (!text) return;
            try { handlers.onPing?.({ ts: new Date().toISOString(), status: text }); } catch (e) { console.error('global onPing error:', e); }
        }));

        unsubscribers.push(socketManager.onEvent('agent:phase', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            resetTimeout(300000);
            try {
                handlers.onTaskPhase?.({
                    name: String(payload?.phase || payload?.name || 'working'),
                    status: String(payload?.status || 'in_progress'),
                    summary: String(payload?.summary || payload?.description || ''),
                });
            } catch (e) { console.error('global onTaskPhase error:', e); }
        }));

        unsubscribers.push(socketManager.onEvent('complete', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            const completeResult = (payload?.payload || payload) as AdkStreamComplete;
            finish(() => {
                try { handlers.onComplete?.(completeResult); } catch (e) { console.error('global onComplete error:', e); }
                resolve(completeResult);
            });
        }));

        unsubscribers.push(socketManager.onEvent('error', (payload) => {
            if (!toolHandler.matchesInvocationEvent(payload, sessionId, invocationId)) return;
            const message = String(payload?.error || payload?.message || 'Arc Server invocation failed');
            finish(() => reject(new Error(message)));
        }));
    });
}

export function handleCloudTtsAndCreditEvent(
    eventType: string,
    data: string,
    endpointManager: AdkEndpointManager,
    handlers: AdkStreamHandlers,
    allowedTurnTtsUtterances: Set<string>,
    state: { lastTurnTtsAcceptedAtMs: number; nonVoiceToolSeenSinceLastTts: boolean }
): boolean {
    if (eventType === 'tts_audio_chunk') {
        const payload = endpointManager.safeJson<any>(data);
        const uid = String(payload?.utterance_id || '');
        const nowMs = Date.now();
        if (uid && !allowedTurnTtsUtterances.has(uid)) {
            const canAddUtterance =
                allowedTurnTtsUtterances.size === 0 ||
                (allowedTurnTtsUtterances.size < 3 &&
                    state.nonVoiceToolSeenSinceLastTts &&
                    nowMs - state.lastTurnTtsAcceptedAtMs >= 12000);
            if (canAddUtterance) {
                allowedTurnTtsUtterances.add(uid);
                state.lastTurnTtsAcceptedAtMs = nowMs;
                state.nonVoiceToolSeenSinceLastTts = false;
            }
        }
        const isAllowedUtterance = !uid || allowedTurnTtsUtterances.has(uid);
        if (
            payload?.audio_b64 &&
            isEchoAgentActive() &&
            !isEchoSpeakerMuted() &&
            !cloudAudioPlayer.getIsMuted() &&
            isAllowedUtterance
        ) {
            cloudAudioPlayer.enqueuePcm16Base64(
                uid,
                Number(payload.seq || 0),
                payload.audio_b64,
                Number(payload.sample_rate || 24000),
                payload.session_id
            );
            try { handlers.onTtsAudioChunk?.(payload); } catch (e) { console.error('onTtsAudioChunk error:', e); }
        }
        return true;
    }
    if (eventType === 'tts_audio_end') {
        const payload = endpointManager.safeJson<any>(data);
        const uid = String(payload?.utterance_id || '');
        if (uid && allowedTurnTtsUtterances.has(uid)) {
            cloudAudioPlayer.finishUtterance(uid);
        }
        try { handlers.onTtsAudioEnd?.(payload || { utterance_id: '' }); } catch (e) { console.error('onTtsAudioEnd error:', e); }
        return true;
    }
    if (eventType === 'tts_audio_canceled') {
        const payload = endpointManager.safeJson<any>(data);
        cloudAudioPlayer.stopLocal(payload?.utterance_id);
        try { handlers.onTtsAudioCanceled?.(payload || {}); } catch (e) { console.error('onTtsAudioCanceled error:', e); }
        return true;
    }
    if (eventType === 'tts_error') {
        const payload = endpointManager.safeJson<any>(data) || { error: data };
        console.warn('[ADK Cloud] Vertex TTS SSE error:', payload);
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-voice-tts-error', { detail: payload }));
            window.dispatchEvent(new CustomEvent('arc-voice-agent-audio-end', { detail: { source: 'cloud', error: payload?.error } }));
        }
        return true;
    }
    if (eventType === 'credit_update') {
        const payload = endpointManager.safeJson<{ remaining_credits: number; cost_usd: number; email: string; cached_input?: number; normal_input?: number; output_tokens?: number; step?: number }>(data);
        if (payload) {
            if (typeof payload.remaining_credits === 'number') {
                setCompatStorage('arc_user_credits', payload.remaining_credits.toString());
            }
            window.dispatchEvent(new CustomEvent('arc-credits-updated', { detail: payload }));
            try { handlers.onCreditUpdate?.(payload); } catch (e) { console.error('onCreditUpdate error:', e); }
        }
        return true;
    }
    return false;
}
