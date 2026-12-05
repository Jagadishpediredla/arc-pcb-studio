import { adkClient } from '../../../services/adk/adkClient';
import { companionMirror } from '../../../services/adk/client/companionMirror';
import {
    getStoredGoogleTtsSpeed,
    getStoredGoogleTtsVoice,
    isEchoAgentActive,
    shouldRequestCloudTTS,
} from '../../../services/voice';
import { serialService } from '../../../services/SerialService';
import { recordTurnUsage } from '../../../services/tokenUsageStore';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { reconcileWithAPI } from '../../../services/contextWindowStore';
import { CLOUD_MODE_TOOLS, ModePillarId } from '../constants/cloudTools';
import { serializeDesktopMessagesForCloud } from '../utils/cloudMessageAdapters';
import { ChatMessage, AgentStep, MessagePart, ChatAttachment } from '../../../types';
import { ContentBlock } from '../../../utils/tokenization';
import { extractActiveToolTitle } from '../../../services/tools/toolTitleSchema';

export interface TurnStreamRunnerOptions {
    effectiveTurnSessionId: string;
    selectedModel: string;
    availableModels: any[];
    modePillar: string;
    specialistAgentId?: string;
    uiState: any;
    contextualPrompt: string;
    userPrompt: string;
    delta: string;
    lastHistoryHash?: string | null;
    historyMismatch: boolean;
    historyToSync: ChatMessage[];
    extraBlocks?: ContentBlock[];
    attachments?: ChatAttachment[];
    streamingMsgId: string;
    chatIdentity: { userId: string; projectId: string; location?: string };
    signal: AbortSignal;
    turnStartTime: number;
    hasLoggedFirstTokenRef: { current: boolean };
    lastActivityAtRef: React.MutableRefObject<number>;
    turnStreamBuffer: any;
    messageParts: MessagePart[];
    partsOrderCounter: { current: number };
    partIndexToStartTime: Map<number, number>;
    partIndexToEndTime: Map<number, number>;
    partIndexToPassIndex: Map<number, number>;
    currentPassIndexRef: { current: number };
    queueTextChunk: (chunk: string, index?: number) => void;
    queueThoughtChunk: (chunk: string, index?: number) => void;
    appendToolPart: (toolStep: AgentStep) => void;
    completeToolPart: (toolName: string, result: any, invocationId?: string, durationMs?: number) => void;
    schedulePartsSync: (immediate?: boolean) => void;
    setLiveTurnUsage: (usage: { normal_input: number; cached_input: number; output_tokens: number } | null) => void;
    setCloudRunStatus: (status: string) => void;
    setLastHistoryHash: (hash: string | null) => void;
    setHistoryMismatch: (mismatch: boolean) => void;
    applymodePillar: (mode: ModePillarId) => void;
    isDataCore: boolean;
}

export interface TurnStreamRunnerResult {
    completedText: string;
    finalText: string;
    streamedText: string;
    streamResult: any;
    usageParsed: any;
}

export async function runTurnStream({
    effectiveTurnSessionId,
    selectedModel,
    availableModels,
    modePillar,
    specialistAgentId,
    uiState,
    contextualPrompt,
    userPrompt,
    delta,
    lastHistoryHash,
    historyMismatch,
    historyToSync,
    extraBlocks,
    attachments,
    streamingMsgId,
    chatIdentity,
    signal,
    turnStartTime,
    hasLoggedFirstTokenRef,
    lastActivityAtRef,
    turnStreamBuffer,
    messageParts,
    partsOrderCounter,
    partIndexToStartTime,
    partIndexToEndTime,
    partIndexToPassIndex,
    currentPassIndexRef,
    queueTextChunk,
    queueThoughtChunk,
    appendToolPart,
    completeToolPart,
    schedulePartsSync,
    setLiveTurnUsage,
    setCloudRunStatus,
    setLastHistoryHash,
    setHistoryMismatch,
    applymodePillar,
    isDataCore,
}: TurnStreamRunnerOptions): Promise<TurnStreamRunnerResult> {

    let streamedText = '';
    let usageParsed: any = null;
    // Monotonic segment counter so each distinct thought/text block freezes its own timer
    let activeSegmentId = 0;
    let lastSegmentKind: 'thought' | 'text' | null = null;
    let lastPayloadIndex: number | undefined = undefined;
    let hasToolsInCurrentPass = false;

    console.log(`[Latency] [${effectiveTurnSessionId}] ⏱️ T3: Dispatching streamChat (+${Math.round(performance.now() - turnStartTime)}ms) [model: ${selectedModel}]`);

    const streamResult = await adkClient.streamChat({
        userId: chatIdentity.userId,
        projectId: chatIdentity.projectId,
        location: chatIdentity.location || undefined,
        clientType: 'desktop',
        sessionId: effectiveTurnSessionId,
        model: 'meta/muse-spark-1.3-contributor',
        provider: availableModels.find(m => m.id === 'meta/muse-spark-1.3-contributor')?.provider || 'openrouter',
        mode: modePillar,
        specialist: specialistAgentId,
        board: uiState?.selectedBoard || '',
        port: uiState?.connectedPort || '',
        serialInventory: serialService.getSerialMetadata(),
        context: '',
        message: contextualPrompt,
        userPrompt,
        delta: delta,
        history_hash: lastHistoryHash || undefined,
        history: (lastHistoryHash && !historyMismatch)
            ? []
            : serializeDesktopMessagesForCloud(historyToSync),
        fullHistoryFallback: serializeDesktopMessagesForCloud(historyToSync),
        blocks: extraBlocks,
        attachments: attachments || [],
        systemInstruction: undefined,
        tools: (CLOUD_MODE_TOOLS as any)[modePillar] || CLOUD_MODE_TOOLS.CODING,
        invocationId: streamingMsgId,
        echoAgentEnabled: isEchoAgentActive(),
        requestTts: isEchoAgentActive() && shouldRequestCloudTTS(),
        ttsVoice: getStoredGoogleTtsVoice(),
        ttsSpeed: getStoredGoogleTtsSpeed(),
    }, {
        onStart: () => {
            if (signal.aborted) return;
            console.log(`[Latency] [${effectiveTurnSessionId}] ⏱️ T4: streamChat started (+${Math.round(performance.now() - turnStartTime)}ms)`);
            setLiveTurnUsage(null);
            setCloudRunStatus('thinking');
        },

        onPing: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();
            if (payload.status === 'thinking' || payload.status === 'processing') {
                setCloudRunStatus('thinking');
            } else {
                setCloudRunStatus(payload.status || 'running');
            }
        },

        onPart: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();
            if (!hasLoggedFirstTokenRef.current && payload.text && payload.text.trim()) {
                hasLoggedFirstTokenRef.current = true;
                console.log(`[Latency] [${effectiveTurnSessionId}] ⚡ T5: TTFT (First Token): +${Math.round(performance.now() - turnStartTime)}ms`);
            }

            const cleanText = payload.text
                .replace(/<<\s*TOOL_CALL:[\s\S]*?(?:>>|>)/gi, '')
                .replace(/<<\s*TOOL_RESULT:[\s\S]*?(?:>>|>)/gi, '')
                .replace(/<<\s*PHASE:[\s\S]*?(?:>>|>)/gi, '')
                .replace(/\[\[COMPLETE_TASK:[\s\S]*?\]\]/g, '')
                .replace(/^Executing tool:[^\n]*\n?/gm, '')
                .replace(/^Task:[^\n]*\n?/gm, '')
                .replace(/^Status:[^\n]*\n?/gm, '')
                .replace(/^Summary:[^\n]*\n?/gm, '');

            if (!cleanText && !payload.thought) return;

            const hasMeaningfulContent = payload.thought
                ? Boolean(payload.text && payload.text.trim())
                : Boolean(cleanText && cleanText.trim());
            if (hasToolsInCurrentPass && hasMeaningfulContent) {
                currentPassIndexRef.current += 1;
                hasToolsInCurrentPass = false;
                lastSegmentKind = null;
                lastPayloadIndex = undefined;
            }

            const segKind: 'thought' | 'text' = payload.thought ? 'thought' : 'text';
            const indexChanged =
                payload.index !== undefined &&
                lastPayloadIndex !== undefined &&
                payload.index !== lastPayloadIndex;
            if (lastSegmentKind !== segKind || indexChanged) {
                activeSegmentId += 1;
                lastSegmentKind = segKind;
                lastPayloadIndex = payload.index;
            }
            const segId = activeSegmentId;
            partIndexToPassIndex.set(segId, currentPassIndexRef.current);
            const now = Date.now();
            if (!partIndexToStartTime.has(segId)) {
                partIndexToStartTime.set(segId, now);
            }
            partIndexToEndTime.set(segId, now);

            if (payload.thought) {
                queueThoughtChunk(payload.text, segId);
            } else if (cleanText) {
                streamedText += cleanText;
                queueTextChunk(cleanText, segId);
            }
        },

        onSessionReady: () => {
            if (signal.aborted) return;
            setCloudRunStatus('thinking');
            console.log('[SSE] Session Ready: Background sync complete.');
        },

        onUsage: (payload) => {
            if (signal.aborted) return;
            reconcileWithAPI(payload as any);
            const model = payload.model || selectedModel || 'unknown';
            const cached = (payload as any).cached_input ?? payload.cached_tokens ?? 0;
            const normal = (payload as any).normal_input ?? Math.max(0, (payload.prompt_tokens ?? 0) - cached);
            const output = (payload as any).output_tokens ?? payload.completion_tokens ?? 0;
            setLiveTurnUsage({ normal_input: normal, cached_input: cached, output_tokens: output });
            if (effectiveTurnSessionId) {
                chatSessionCache.setSessionUsage(effectiveTurnSessionId, { normal_input: normal, cached_input: cached, output_tokens: output });
            }
            usageParsed = {
                ...payload,
                promptTokens: normal,
                normal_input: normal,
                completionTokens: output,
                output_tokens: output,
                cachedTokens: cached,
                cached_input: cached,
                totalTokens: normal + cached + output,
                model,
                provider: (payload as any).provider || availableModels.find(m => m.id === model)?.provider || 'openrouter'
            };

            // Final turn usage is committed once in turnHistoryFinalizer to prevent double-counting
        },

        onToolCall: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();
            setCloudRunStatus('executing_tools');
            hasToolsInCurrentPass = true;
            // Boundary between tool calls and subsequent thoughts so prior thought timers stay frozen
            lastSegmentKind = null;
            lastPayloadIndex = undefined;

            const id = payload.invocationId || `tool_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const args = payload.args || {};
            const explicitTitle = extractActiveToolTitle(args) || args.title || args.toolAction || args.toolSummary;
            const fullPath = args.path || args.file_path || args.filename || '';
            const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : '';
            const actionTitle = explicitTitle 
                ? (fname && !explicitTitle.includes(fname) ? `${explicitTitle} · ${fname}` : explicitTitle)
                : `${payload.name.replace(/_/g, ' ')}${fname ? ` · ${fname}` : ''}`;

            appendToolPart({
                id: id,
                tool: payload.name,
                status: 'running',
                details: { args: payload.args, invocationId: id, startedAt: Date.now() },
                timestamp: Date.now(),
                startedAt: Date.now(),
                type: 'tool',
                passIndex: currentPassIndexRef.current,
                title: actionTitle
            } as any);

            companionMirror.emitStreamEvent('tool_call', effectiveTurnSessionId, {
                id,
                name: payload.name,
                args: payload.args,
                invocationId: id,
                title: actionTitle,
            });

            // Stream active tool activity banner so user sees exactly what tool is running
            // Tool part already recorded via appendToolPart above

            schedulePartsSync(true);
        },

        onToolResult: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();

            const id = payload.invocationId;
            
            completeToolPart(payload.name, payload.result, id, (payload as any).durationMs);
            const hasMoreRunningTools = messageParts.some(
                (p: any) => p.type === 'tool_group' && Array.isArray(p.steps) && p.steps.some((s: any) => s?.status === 'running' || s?.status === 'pending')
            );
            setCloudRunStatus(hasMoreRunningTools ? 'executing_tools' : 'thinking');
            companionMirror.emitStreamEvent('tool_result', effectiveTurnSessionId, {
                id,
                name: payload.name,
                result: typeof payload.result === 'string' ? payload.result.slice(0, 4000) : payload.result,
                invocationId: id,
            });
            schedulePartsSync(true);
        },

        onModeChange: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();
            if (!isDataCore && !specialistAgentId) applymodePillar((payload.new_mode || modePillar) as ModePillarId);
        },

        onTaskPhase: (payload) => {
            if (signal.aborted) return;
            lastActivityAtRef.current = Date.now();
            setCloudRunStatus('executing_tools');

            const phaseName = payload.name || 'Working...';
            if (!messageParts.some(p => p.type === 'phase' && p.content === phaseName)) {
                messageParts.push({ type: 'phase' as any, content: phaseName, order: partsOrderCounter.current++, passIndex: currentPassIndexRef.current } as any);
                // Phase part already recorded in messageParts above
                schedulePartsSync(true);
            }
        },

        onCreditUpdate: (payload) => {
            if (signal.aborted) return;
            if (typeof (payload as any).normal_input === 'number' || typeof (payload as any).cached_input === 'number') {
                const normal = (payload as any).normal_input ?? 0;
                const cached = (payload as any).cached_input ?? 0;
                const output = (payload as any).output_tokens ?? 0;
                setLiveTurnUsage({ normal_input: normal, cached_input: cached, output_tokens: output });
                if (effectiveTurnSessionId) {
                    chatSessionCache.setSessionUsage(effectiveTurnSessionId, { normal_input: normal, cached_input: cached, output_tokens: output });
                }
            }
            companionMirror.emitStreamEvent('usage', effectiveTurnSessionId, payload);
            console.log(`[ChatSidebar] 🪙 Credit update received: Remaining $${payload.remaining_credits.toFixed(4)} USD (-$${payload.cost_usd.toFixed(6)})`);
        },

        onComplete: (payload) => {
            if (signal.aborted) return;
            console.log(`[Latency] [${effectiveTurnSessionId}] 🏁 T6: Turn Completed in ${Math.round(performance.now() - turnStartTime)}ms total`);
            setCloudRunStatus('complete');
            companionMirror.emitStreamEvent('complete', effectiveTurnSessionId, payload);

            if (payload.history_hash) {
                setLastHistoryHash(payload.history_hash);
                setHistoryMismatch(false);
            }

            const compNormal = (payload as any).normal_input ?? (payload as any).usage?.normal_input;
            const compCached = (payload as any).cached_input ?? (payload as any).usage?.cached_input;
            const compOutput = (payload as any).output_tokens ?? (payload as any).usage?.output_tokens;
            if (compNormal !== undefined || compCached !== undefined || compOutput !== undefined) {
                const normal = compNormal ?? 0;
                const cached = compCached ?? 0;
                const output = compOutput ?? 0;
                setLiveTurnUsage({ normal_input: normal, cached_input: cached, output_tokens: output });
                if (effectiveTurnSessionId) {
                    chatSessionCache.setSessionUsage(effectiveTurnSessionId, { normal_input: normal, cached_input: cached, output_tokens: output });
                }
            }
        },

        onHistoryMismatch: (payload) => {
            setHistoryMismatch(true);
            setLastHistoryHash(payload.server_hash);
        }
    }, signal);

    const completedText = typeof streamResult.response === 'string'
        ? streamResult.response
        : (streamResult.response?.text || '');
    const finalText = completedText || streamedText || 'No response from Arc Server.';

    const remaining = finalText.slice(streamedText.length);
    if (remaining) {
        if (hasToolsInCurrentPass && remaining.trim()) {
            currentPassIndexRef.current += 1;
            hasToolsInCurrentPass = false;
            lastSegmentKind = null;
        }
        if (lastSegmentKind !== 'text') {
            activeSegmentId += 1;
            lastSegmentKind = 'text';
        }
        partIndexToPassIndex.set(activeSegmentId, currentPassIndexRef.current);
        turnStreamBuffer.pushChunk('text', remaining, activeSegmentId);
    }
    if (typeof (turnStreamBuffer as any).endStream === 'function') {
        (turnStreamBuffer as any).endStream();
    }
    turnStreamBuffer.flush();

    if (streamResult.metadata) {
        reconcileWithAPI(streamResult.metadata);
    }

    return {
        completedText,
        finalText,
        streamedText,
        streamResult,
        usageParsed,
    };
}
