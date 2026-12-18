import { setCompatStorage } from '../../../utils/arcStorage';
import { saveCachedFiveHourWindow } from '../../../utils/creditsFormatter';
import { getArcSystemPrompt } from '../../ai/systemPrompt';
import { cloudAudioPlayer } from '../../voice/cloudAudioPlayer';
import { getStoredGoogleTtsSpeed, getStoredGoogleTtsVoice } from '../../voice/cloudTtsPreferences';
import { isEchoAgentActive, isEchoSpeakerMuted } from '../../voice/echoContextBuilder';
import { shouldRequestCloudTTS } from '../../voice/voiceCapability';
import {
    adkDeltaStore,
    awaitSocketInvocationSettlement,
    buildCloudToolSchemas,
    handleCloudTtsAndCreditEvent,
    parseRetryAfterMs,
} from './adkDeltaAgreement';
import { AdkEndpointManager } from './adkEndpointManager';
import { AdkSocketManager } from './adkSocketManager';
import { AdkToolHandler } from './adkToolHandler';
import {
    AdkChatRequest,
    AdkStreamHandlers,
    AdkStreamComplete,
    AdkPartEvent,
    AdkModeChangeEvent,
    AdkToolCallEvent,
    AdkJobUsage,
    getUSBPVerifyEnabled,
} from './adkTypes';

export class AdkCloudStreamer {
    private endpointManager: AdkEndpointManager;
    private socketManager: AdkSocketManager;
    private toolHandler: AdkToolHandler;
    private onInspectModelsHash?: (hash: string | null) => void;

    constructor(
        endpointManager: AdkEndpointManager,
        socketManager: AdkSocketManager,
        toolHandler: AdkToolHandler,
        onInspectModelsHash?: (hash: string | null) => void
    ) {
        this.endpointManager = endpointManager;
        this.socketManager = socketManager;
        this.toolHandler = toolHandler;
        this.onInspectModelsHash = onInspectModelsHash;
    }

    public async awaitInvocationSettlement(
        sessionId: string | undefined,
        invocationId: string,
        handlers: AdkStreamHandlers,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        return await awaitSocketInvocationSettlement(
            this.socketManager,
            this.toolHandler,
            sessionId,
            invocationId,
            handlers,
            signal
        );
    }

    public async executeCloudChatStream(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        invocationId: string,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        const identity = this.endpointManager.resolveIdentity(request);
        this.socketManager.updateConnectionState('connecting');

        let attempts = 0;
        const maxAttempts = 15;
        let lastEventId: string | undefined = undefined;
        let forceReseed = Boolean(request.force_reseed);
        let refreshedAuthFor401 = false;
        const allowedTurnTtsUtterances = new Set<string>();
        const ttsState = {
            lastTurnTtsAcceptedAtMs: 0,
            nonVoiceToolSeenSinceLastTts: false,
        };

        try {
            while (attempts < maxAttempts) {
                attempts++;
                const controller = new AbortController();
                const onCallerAbort = () => controller.abort();
                if (signal) {
                    if (signal.aborted) {
                        throw new DOMException('Aborted', 'AbortError');
                    }
                    signal.addEventListener('abort', onCallerAbort, { once: true });
                }
                const timeoutId = setTimeout(() => controller.abort(), 45000);
                let hasEmittedTokens = false;
                let hasToolCalls = false;

                try {
                    const deltaState = adkDeltaStore.get(request.sessionId);
                    const effectiveBootId = request.client_boot_id || deltaState?.serverBootId || adkDeltaStore.getServerBootId();
                    const effectiveHistoryHash = forceReseed
                        ? undefined
                        : (request.history_hash || deltaState?.historyHash);
                    const effectiveHistory = forceReseed
                        ? (request.fullHistoryFallback || request.history || [])
                        : (request.history || []);

                    const streamHeaders: Record<string, string> = {
                        ...this.endpointManager.buildChatHeaders(identity),
                        Accept: 'text/event-stream',
                    };
                    if (lastEventId) {
                        streamHeaders['Last-Event-ID'] = lastEventId;
                    }
                    if (effectiveBootId) {
                        streamHeaders['X-Client-Boot-ID'] = effectiveBootId;
                    }
                    if (deltaState?.sessionToken || request.session_token) {
                        streamHeaders['X-Session-Token'] = String(deltaState?.sessionToken || request.session_token);
                    }

                    let res: Response;
                    cloudAudioPlayer.setActiveSession(request.sessionId);
                    const echoEnabled = request.echoAgentEnabled ?? isEchoAgentActive();
                    const resolvedTools = buildCloudToolSchemas(request.tools, echoEnabled);
                    try {
                        res = await fetch(`${this.endpointManager.baseUrl}/v1/chat/stream`, {
                            method: 'POST',
                            headers: await this.endpointManager.withAuthHeaders(streamHeaders, refreshedAuthFor401),
                            signal: controller.signal,
                            body: JSON.stringify({
                                message: request.message,
                                session_id: request.sessionId,
                                user_id: identity.userId,
                                user_email: identity.userEmail || '',
                                project_id: identity.projectId,
                                model: request.model,
                                provider: request.provider,
                                mode: request.mode,
                                specialist: request.specialist,
                                force_mode: request.forceMode ?? false,
                                location: request.location,
                                board: request.board,
                                port: request.port,
                                invocation_id: invocationId,
                                last_event_id: lastEventId,
                                attachments: request.attachments || [],
                                blocks: request.blocks || [],
                                context: request.context || '',
                                delta: request.delta || '',
                                history: effectiveHistory,
                                history_hash: effectiveHistoryHash,
                                client_boot_id: effectiveBootId,
                                session_token: deltaState?.sessionToken || request.session_token,
                                force_reseed: forceReseed || undefined,
                                serial_inventory: request.serialInventory || [],
                                system_instruction: request.systemInstruction || getArcSystemPrompt(),
                                usbp_verify: getUSBPVerifyEnabled(),
                                tools: resolvedTools,
                                echo_agent_enabled: echoEnabled,
                                request_tts: (request.requestTts ?? (echoEnabled && shouldRequestCloudTTS())) && !isEchoSpeakerMuted(),
                                tts_voice: request.ttsVoice || getStoredGoogleTtsVoice(),
                                tts_speed: request.ttsSpeed ?? getStoredGoogleTtsSpeed(),
                            }),
                        });
                    } catch (fetchErr: any) {
                        console.error('[AdkClient] streamChat fetch failed:', {
                            url: `${this.endpointManager.baseUrl}/v1/chat/stream`,
                            error: fetchErr?.message || String(fetchErr),
                            signalAborted: signal?.aborted,
                            controllerAborted: controller.signal.aborted,
                            status: fetchErr?.status
                        });
                        throw fetchErr;
                    }

                    clearTimeout(timeoutId);
                    if (this.onInspectModelsHash) {
                        this.onInspectModelsHash(res.headers.get('x-models-hash'));
                    }
                    adkDeltaStore.updateFromHeaders(request.sessionId, res.headers);

                    if (!res.ok) {
                        if (res.status === 401 && !refreshedAuthFor401) {
                            refreshedAuthFor401 = true;
                            const refreshedToken = await this.endpointManager.getFirebaseIdToken(true);
                            if (refreshedToken) {
                                signal?.removeEventListener('abort', onCallerAbort);
                                continue;
                            }
                        }
                        const errorText = await this.endpointManager.safeReadText(res);
                        const retryAfterMs = parseRetryAfterMs(res, errorText);
                        let parsedErr: any = null;
                        try {
                            const rawParsed = JSON.parse(errorText);
                            parsedErr = rawParsed?.error || rawParsed;
                        } catch {
                            parsedErr = null;
                        }
                        const errorCode = typeof parsedErr?.code === 'string' ? parsedErr.code : '';
                        const errorType = typeof parsedErr?.type === 'string' ? parsedErr.type : '';
                        const isFiveHourLimit =
                            errorCode === 'FIVE_HOUR_LIMIT_EXCEEDED' ||
                            errorType === 'window_limit_exceeded';
                        const isCreditExhausted =
                            res.status === 402 ||
                            errorCode === 'INSUFFICIENT_CREDITS' ||
                            errorCode === 'SUBSCRIPTION_EXPIRED' ||
                            errorCode === 'SUBSCRIPTION_CANCELLED';

                        if (parsedErr?.window_5h) {
                            saveCachedFiveHourWindow(parsedErr.window_5h);
                        }
                        if (isCreditExhausted || isFiveHourLimit) {
                            const remBal = typeof parsedErr?.credits === 'number'
                                ? parsedErr.credits
                                : (isCreditExhausted ? 0 : undefined);
                            if (typeof remBal === 'number') {
                                setCompatStorage('arc_user_credits', remBal.toString());
                            }
                            if (typeof window !== 'undefined') {
                                window.dispatchEvent(new CustomEvent('arc-credits-updated', {
                                    detail: {
                                        ...(typeof remBal === 'number' ? { remaining_credits: remBal, credits: remBal } : {}),
                                        ...(parsedErr?.window_5h ? { window_5h: parsedErr.window_5h } : {}),
                                    },
                                }));
                            }
                        }

                        const isOverloadStatus = !isFiveHourLimit && !isCreditExhausted && (
                            res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504 || res.status === 500
                        );

                        const friendlyMessage = (isCreditExhausted || isFiveHourLimit) && typeof parsedErr?.message === 'string' && parsedErr.message.trim()
                            ? parsedErr.message.trim()
                            : `Arc Server (${res.status}): ${errorText}`;

                        const errObj: any = new Error(friendlyMessage);
                        errObj.status = res.status;
                        errObj.code = errorCode;
                        errObj.retryAfter = retryAfterMs;
                        errObj.isOverload = isOverloadStatus;
                        errObj.isFiveHourLimit = isFiveHourLimit;
                        errObj.isCreditExhausted = isCreditExhausted;
                        throw errObj;
                    }

                    this.socketManager.updateConnectionState('connected');
                    console.log(`[Arc-Bridge] [${request.sessionId || 'session'}] ⚡ Stream connected (Status: ${res.status})`);

                    const reader = res.body!.getReader();
                    const decoder = new TextDecoder('utf-8');
                    let buffer = '';
                    let completedPayload: AdkStreamComplete | null = null;

                    const IDLE_WATCHDOG_MS = 35000;
                    let idleTimer: any = null;
                    const readWithWatchdog = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
                        return new Promise((resolve, reject) => {
                            idleTimer = setTimeout(() => {
                                try { reader.cancel().catch(() => {}); } catch { }
                                try { controller.abort(); } catch { }
                                reject(new Error('Cloud stream stalled: No response chunks received for 35s. Aborting zombie connection.'));
                            }, IDLE_WATCHDOG_MS);
                            reader.read().then(
                                (r) => { clearTimeout(idleTimer); resolve(r); },
                                (e) => { clearTimeout(idleTimer); reject(e); }
                            );
                        });
                    };

                    let readResult = await readWithWatchdog();
                    while (!readResult.done) {
                        buffer += decoder.decode(readResult.value, { stream: true }).replace(/\r\n/g, '\n');

                        let blockEnd = buffer.indexOf('\n\n');
                        while (blockEnd >= 0) {
                            const block = buffer.slice(0, blockEnd);
                            buffer = buffer.slice(blockEnd + 2);

                            const { eventType, data, eventId } = this.endpointManager.parseSSEBlock(block);
                            if (eventId) {
                                lastEventId = eventId;
                            }
                            if (!eventType) {
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }

                            if (eventType === 'start') {
                                const startPayload = this.endpointManager.safeJson<any>(data);
                                adkDeltaStore.updateFromStartEvent(request.sessionId, startPayload);
                                try { handlers.onStart?.(); } catch (e) { console.error('onStart error:', e); }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'history_mismatch') {
                                const mismatchPayload = this.endpointManager.safeJson<any>(data) || {
                                    server_hash: '',
                                    client_hash: effectiveHistoryHash || '',
                                    session_id: request.sessionId || '',
                                };
                                adkDeltaStore.invalidate(request.sessionId, mismatchPayload.server_boot_id);
                                try { handlers.onHistoryMismatch?.(mismatchPayload); } catch (e) { console.error('onHistoryMismatch error:', e); }
                                const canResyncWithFallback = !forceReseed &&
                                    ((request.fullHistoryFallback && request.fullHistoryFallback.length > 0) ||
                                        (request.history && request.history.length > 0));
                                if (canResyncWithFallback && !hasEmittedTokens && !hasToolCalls) {
                                    forceReseed = true;
                                    try { reader.cancel().catch(() => {}); } catch { }
                                    const resyncErr: any = new Error(`Delta history resync required (${mismatchPayload.reason || 'mismatch'})`);
                                    resyncErr.isDeltaResync = true;
                                    resyncErr.retryAfter = 10;
                                    throw resyncErr;
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (handleCloudTtsAndCreditEvent(
                                eventType,
                                data,
                                this.endpointManager,
                                handlers,
                                allowedTurnTtsUtterances,
                                ttsState
                            )) {
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'text') {
                                const token = this.toolHandler.extractToken(data);
                                if (token) {
                                    hasEmittedTokens = true;
                                    try { handlers.onToken?.(token); } catch (e) { console.error('onToken error:', e); }
                                    try { handlers.onPart?.({ text: token, index: 0 }); } catch (e) { console.error('onPart error:', e); }
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'part') {
                                const payload = this.endpointManager.safeJson<AdkPartEvent>(data);
                                if (payload) {
                                    hasEmittedTokens = true;
                                    try { handlers.onPart?.(payload); } catch (e) { console.error('onPart error:', e); }
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'mode_change') {
                                const payload = this.endpointManager.safeJson<AdkModeChangeEvent>(data) || { new_mode: data };
                                try { handlers.onModeChange?.(payload); } catch (e) { console.error('onModeChange error:', e); }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'phase' || eventType === 'task_phase') {
                                const payload = this.endpointManager.safeJson<{ name: string; status: string; summary: string }>(data);
                                if (payload) {
                                    try { handlers.onTaskPhase?.(payload); } catch (e) { console.error('onTaskPhase error:', e); }
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'tool_call' || eventType === 'tool_call_request') {
                                hasToolCalls = true;
                                const rawPayload = this.endpointManager.safeJson<any>(data) || { name: 'tool', args: data };
                                const toolName = rawPayload.name || rawPayload.toolName || rawPayload.tool || rawPayload.function?.name || 'tool';
                                let args = rawPayload.args || rawPayload.arguments || rawPayload.function?.arguments;
                                if (typeof args === 'string') {
                                    try { args = JSON.parse(args); } catch (_) {}
                                }
                                const lowerName = String(toolName || '').toLowerCase();
                                const wrappedLower = String(args?.tool_name || args?.tool || '').toLowerCase();
                                const isVoiceCall =
                                    lowerName === 'voice_response' ||
                                    lowerName === 'voice_output' ||
                                    lowerName === 'speak_voice' ||
                                    wrappedLower === 'voice_response' ||
                                    wrappedLower === 'voice_output' ||
                                    wrappedLower === 'speak_voice';
                                if (!isVoiceCall) {
                                    ttsState.nonVoiceToolSeenSinceLastTts = true;
                                }
                                if (rawPayload.server_tts_handled && args && typeof args === 'object') {
                                    args = { ...args, server_tts_handled: true };
                                }
                                const callInvId = rawPayload.invocation_id || rawPayload.invocationId || rawPayload.id || `call_${Date.now()}`;
                                const payload: AdkToolCallEvent = {
                                    name: toolName,
                                    args: args || {},
                                    invocationId: callInvId
                                };
                                try { handlers.onToolCall?.(payload); } catch (e) { console.error('onToolCall error:', e); }
                                try { handlers.onPing?.({ ts: new Date().toISOString(), status: `Executing ${toolName}` }); } catch (e) {}
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'waiting_for_tool_result') {
                                try { handlers.onPing?.({ ts: new Date().toISOString(), status: 'executing_tools' }); } catch (e) {}
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'tool_result') {
                                const payload = this.toolHandler.normalizeToolResultPayload(this.endpointManager.safeJson<any>(data)) || { name: 'tool', result: data, status: 'success' };
                                try { handlers.onToolResult?.(payload); } catch (e) { console.error('onToolResult error:', e); }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'usage') {
                                const payload = this.endpointManager.safeJson<AdkJobUsage>(data);
                                if (payload) {
                                    try { handlers.onUsage?.(payload); } catch (e) { console.error('onUsage error:', e); }
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'complete') {
                                completedPayload = this.endpointManager.safeJson<AdkStreamComplete>(data) || { response: data };
                                adkDeltaStore.updateFromComplete(request.sessionId, completedPayload);
                                const quotaObj = (completedPayload as any)?.quota || {};
                                const rem = (completedPayload as any)?.remaining_credits ?? quotaObj.remaining_credits;
                                const win5h = quotaObj.window_5h ?? (completedPayload as any)?.window_5h;
                                const dailyCostUsd = quotaObj.daily_cost_usd ?? (completedPayload as any)?.daily_cost_usd;
                                const planReqs = quotaObj.plan_requests ?? (completedPayload as any)?.plan_requests;
                                if (win5h) {
                                    saveCachedFiveHourWindow(win5h);
                                }
                                if (typeof rem === 'number' || win5h || typeof dailyCostUsd === 'number' || typeof planReqs === 'number') {
                                    if (typeof rem === 'number') {
                                        setCompatStorage('arc_user_credits', rem.toString());
                                    }
                                    window.dispatchEvent(new CustomEvent('arc-credits-updated', {
                                        detail: {
                                            ...(typeof rem === 'number' ? { remaining_credits: rem, credits: rem } : {}),
                                            ...(typeof dailyCostUsd === 'number' ? { daily_cost_usd: dailyCostUsd } : {}),
                                            ...(typeof planReqs === 'number' ? { plan_requests: planReqs } : {}),
                                            ...(win5h ? { window_5h: win5h } : {}),
                                        },
                                    }));
                                }
                                try { handlers.onComplete?.(completedPayload); } catch (e) { console.error('onComplete error:', e); }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }
                            if (eventType === 'ping') {
                                const payload = this.endpointManager.safeJson<{ ts: string; status: string }>(data);
                                if (payload) {
                                    try { handlers.onPing?.({ ts: payload.ts, status: payload.status }); } catch (e) { console.error('onPing error:', e); }
                                }
                                blockEnd = buffer.indexOf('\n\n');
                                continue;
                            }

                            blockEnd = buffer.indexOf('\n\n');
                        }

                        readResult = await readWithWatchdog();
                    }

                    signal?.removeEventListener('abort', onCallerAbort);
                    if (completedPayload) {
                        return completedPayload;
                    }

                    if (hasEmittedTokens || hasToolCalls) {
                        const syntheticComplete: AdkStreamComplete = {
                            response: '',
                        };
                        try { handlers.onComplete?.(syntheticComplete); } catch { }
                        return syntheticComplete;
                    }

                    return await this.awaitInvocationSettlement(request.sessionId, invocationId, handlers, signal);
                } catch (err: any) {
                    clearTimeout(timeoutId);
                    signal?.removeEventListener('abort', onCallerAbort);
                    const errMsg = String(err?.message || err);
                    const isNonRetriable = errMsg.includes('404') || errMsg.includes('NOT_FOUND') || errMsg.includes('Publisher model') || errMsg.includes('401') || errMsg.includes('403');

                    if (signal?.aborted || isNonRetriable) {
                        throw err;
                    }
                    if (hasToolCalls) {
                        throw err;
                    }
                    if (attempts >= maxAttempts) {
                        throw err;
                    }

                    if (err?.isDeltaResync) {
                        continue;
                    }

                    const MAX_BACKOFF_MS = 8000;
                    let backoffMs: number;

                    if (err?.retryAfter && err.retryAfter > 0) {
                        backoffMs = Math.min(err.retryAfter, MAX_BACKOFF_MS);
                    } else if (attempts === 1) {
                        backoffMs = 200 + Math.floor(Math.random() * 150);
                    } else {
                        const baseDelay = 400 * Math.pow(1.6, attempts - 2);
                        backoffMs = Math.min(baseDelay, MAX_BACKOFF_MS);
                        const jitter = (Math.random() * 0.5 - 0.25) * backoffMs;
                        backoffMs = Math.min(Math.max(backoffMs + jitter, 300), MAX_BACKOFF_MS);
                    }

                    console.warn(`[AdkClient] Cloud load detected (attempt ${attempts}/${maxAttempts}). Dynamic probe in ${Math.round(backoffMs)}ms (cap: 8s)...`, err);

                    try {
                        handlers.onPing?.({
                            ts: new Date().toISOString(),
                            status: err?.status === 429 ? 'server_busy_retrying' : 'reconnecting',
                            attempt: attempts,
                            wait_ms: Math.round(backoffMs)
                        });
                    } catch { }

                    await new Promise<void>((resolve, reject) => {
                        if (signal?.aborted) {
                            reject(new DOMException('Aborted', 'AbortError'));
                            return;
                        }
                        const onAbort = () => {
                            clearTimeout(waitTimer);
                            reject(new DOMException('Aborted', 'AbortError'));
                        };
                        const waitTimer = setTimeout(() => {
                            signal?.removeEventListener('abort', onAbort);
                            resolve();
                        }, backoffMs);
                        signal?.addEventListener('abort', onAbort, { once: true });
                    });
                }
            }
            throw new Error('Arc Server (429): Temporarily at maximum capacity. Please retry shortly.');
        } finally {
            this.socketManager.updateConnectionState('idle');
            console.log(`[Arc-Bridge] [${request.sessionId || 'session'}] 💤 Stream turn ended, state reset to idle (Cloud Run dormant).`);
        }
    }
}
