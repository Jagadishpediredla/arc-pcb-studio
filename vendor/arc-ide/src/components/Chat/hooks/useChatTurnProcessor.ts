import { startTransition, useCallback } from 'react';
import { STREAM_UI_UPDATE_INTERVAL_MS } from '../../../hooks/useTokenBuffer';
import { ChatMessage, ContentBlock, ChatAttachment, AgentStep, MessagePart } from '../../../types';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { buildCompactionCheckpointChatMessage, RECENT_MESSAGES_PRESERVE } from '../../../services/agents/core/MemoryManager';
import { projectMemoryPipeline } from '../../../services/memory';
import { soundService } from '../../../services/soundService';
import { useFileZustandStore } from '../../../store/FileStore';
import { getNextMessageSequence } from '../../../utils/chatHistoryUtils';
import { createMessageId } from '../utils/cloudMessageAdapters';
import { ModePillarId } from '../constants/cloudTools';

import { buildContextualPrompt, computeDeltaContext } from '../pipeline/deltaContextBuilder';
import { buildEchoSystemContext } from '../../../services/voice/echoContextBuilder';
import { recordEchoUserTurn } from '../../../services/voice/echoTelemetry';
import { finalizeLocalHistory as finalizeLocalHistoryPipeline } from '../pipeline/turnHistoryFinalizer';
import { upsertToolStep, completeToolPart as completeToolPartPipeline } from '../pipeline/toolStepReconciler';
import { runTurnStream } from '../pipeline/turnStreamRunner';
import { handleTurnError } from '../pipeline/turnErrorHandler';
import { handleTurnPostProcessing } from '../pipeline/turnPostProcessing';
import { companionMirror } from '../../../services/adk/client/companionMirror';

export interface UseChatTurnProcessorOptions {
    activeSessionId: string;
    adkSessionIdRef: React.MutableRefObject<string>;
    sessionIdRef: React.MutableRefObject<string>;
    streamingMsgIdRef: React.MutableRefObject<string | null>;
    modePillar: string;
    applymodePillar: (mode: ModePillarId) => void;
    specialistAgentId?: string;
    uiState: any;
    projectPath?: string;
    chatIdentity: { userId: string; projectId: string; location?: string };
    pendingDynamicSkillsRef: React.MutableRefObject<any[]>;
    pendingDynamicMCPRef: React.MutableRefObject<any[]>;
    selectedModel: string;
    availableModels: any[];
    sidebarId?: string;
    isDataCore: boolean;
    isCommandPanelOpen?: boolean;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setReasoningText: React.Dispatch<React.SetStateAction<string>>;
    setLiveTurnUsage: React.Dispatch<React.SetStateAction<any>>;
    setCloudRunStatus: React.Dispatch<React.SetStateAction<string>>;
    setLastHistoryHash: React.Dispatch<React.SetStateAction<string | null>>;
    setHistoryMismatch: React.Dispatch<React.SetStateAction<boolean>>;
    lastHistoryHash: string | null;
    historyMismatch: boolean;
    abortControllerRef: React.MutableRefObject<AbortController | null>;
    isStoppingRef: React.MutableRefObject<boolean>;
    isTimeoutRef: React.MutableRefObject<boolean>;
    lastActivityAtRef: React.MutableRefObject<number>;
    refreshUsageSummary: (sessionId?: string) => Promise<void>;
    persistDisplayedHistory: (messages: ChatMessage[], sessionId: string, options?: { syncCloud?: boolean; isFinal?: boolean }) => Promise<void>;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    pendingCommentsRef: React.MutableRefObject<any[]>;
    popNextQueuedComment: () => { text: string; blocks?: ContentBlock[] } | null;
    autoCommitEnabled: boolean;
    autoCommitVCS: (prompt: string, userMessageId: string, streamingMsgId: string | null, preTurnCommitId?: string) => void;
    setLoginModalOpen: (open: boolean) => void;
    handleSendRef: React.MutableRefObject<any>;
}

export interface UseChatTurnProcessorReturn {
    processTurn: (
        currentHistory: ChatMessage[],
        prompt: string,
        userMessageId?: string,
        overrideSessionId?: string,
        extraBlocks?: ContentBlock[],
        attachments?: ChatAttachment[],
        preTurnCommitId?: string,
        turnStartTime?: number,
        extraSystemContext?: string
    ) => Promise<void>;
}

export function useChatTurnProcessor({
    activeSessionId,
    adkSessionIdRef,
    sessionIdRef,
    streamingMsgIdRef,
    modePillar,
    applymodePillar,
    specialistAgentId,
    uiState,
    chatIdentity,
    projectPath,
    pendingDynamicSkillsRef,
    pendingDynamicMCPRef,
    selectedModel,
    availableModels,
    sidebarId,
    isDataCore,
    isCommandPanelOpen,
    setIsLoading,
    setReasoningText,
    setLiveTurnUsage,
    setCloudRunStatus,
    setLastHistoryHash,
    setHistoryMismatch,
    lastHistoryHash,
    historyMismatch,
    abortControllerRef,
    isStoppingRef,
    isTimeoutRef,
    lastActivityAtRef,
    refreshUsageSummary,
    persistDisplayedHistory,
    onUpdateHistory,
    pendingCommentsRef,
    popNextQueuedComment,
    autoCommitEnabled,
    autoCommitVCS,
    setLoginModalOpen,
    handleSendRef,
}: UseChatTurnProcessorOptions): UseChatTurnProcessorReturn {

    const processTurn = useCallback(async (
        currentHistory: ChatMessage[],
        prompt: string,
        userMessageId?: string,
        overrideSessionId?: string,
        extraBlocks?: ContentBlock[],
        attachments?: ChatAttachment[],
        preTurnCommitId?: string,
        turnStartTime: number = performance.now(),
        extraSystemContext?: string
    ) => {
        let hasLoggedFirstToken = false;
        const hasLoggedFirstTokenRef = { current: false };

        const effectiveTurnSessionId = overrideSessionId || activeSessionId || adkSessionIdRef.current;
        if (!effectiveTurnSessionId) {
            console.error('[Chat] Cannot process turn: no active session ID');
            setIsLoading(false);
            return;
        }

        const turnAbortController = new AbortController();
        abortControllerRef.current = turnAbortController;
        chatSessionCache.setAbortController(effectiveTurnSessionId, turnAbortController);
        chatSessionCache.setSessionRunning(effectiveTurnSessionId, true);

        const signal = turnAbortController.signal;
        const turnStreamBuffer = chatSessionCache.getOrCreateStreamBuffer(effectiveTurnSessionId);

        const updateTurnSessionHistory = (
            updater: (prev: ChatMessage[]) => ChatMessage[],
            live = false,
        ) => {
            const next = chatSessionCache.updateMessages(effectiveTurnSessionId, updater, { live });
            if (sessionIdRef.current === effectiveTurnSessionId) {
                if (live) startTransition(() => onUpdateHistory(next));
                else onUpdateHistory(next);
            }
        };

        if (chatSessionCache.get(effectiveTurnSessionId).length === 0 && currentHistory.length > 0) {
            chatSessionCache.set(effectiveTurnSessionId, currentHistory);
        }

        

        // Single unified compaction runs inside AgentRuntimeLoop (MemoryManager) with archive + overflow retry
        const effectiveHistory = currentHistory;

        const contextualPrompt = buildContextualPrompt({
            prompt,
            extraBlocks,
            uiState,
            specialistAgentId,
            modePillar,
            isCommandPanelOpen,
        });

        let usageParsed: any = null;
        let turnFailed = false;
        const messageParts: MessagePart[] = [];
        const partsOrderCounter = { current: 0 };
        let partsSyncTimeout: ReturnType<typeof setTimeout> | null = null;
        let unsubscribe: (() => void) | null = null;
        const partIndexToOrder = new Map<number, number>();
        const partIndexToPassIndex = new Map<number, number>();
        const currentPassIndexRef = { current: 0 };
        const partIndexToStartTime = new Map<number, number>();
        const partIndexToEndTime = new Map<number, number>();

        const finalizeLocalHistory = (
            currHist: ChatMessage[],
            streamingMsgId: string,
            finalText: string,
            streamResult?: any,
            isError = false,
            errorText?: string,
            isStopped = false
        ) => finalizeLocalHistoryPipeline({
            currentHistory: currHist,
            streamingMsgId,
            finalText,
            streamResult,
            isError,
            errorText,
            isStopped,
            messageParts,
            usageParsed,
            selectedModel,
            effectiveTurnSessionId,
            setLiveTurnUsage,
            turnStartTime,
        });

        try {
            if (signal.aborted) {
                if (sessionIdRef.current === effectiveTurnSessionId) {
                    setIsLoading(false);
                }
                const abortedMsgId = chatSessionCache.getStreamingMsgId(effectiveTurnSessionId);
                if (abortedMsgId) {
                    updateTurnSessionHistory(prev => prev.filter(m => m.id !== abortedMsgId));
                    chatSessionCache.setStreamingMsgId(effectiveTurnSessionId, null);
                }
                return;
            }

            const queueTextChunk = (visible: string, index?: number) => {
                if (!visible) return;
                turnStreamBuffer.pushChunk('text', visible, index);
            };

            const queueThoughtChunk = (visible: string, index?: number) => {
                if (!visible) return;
                turnStreamBuffer.pushChunk('thought', visible, index);
            };

            const toolSnapshots = new WeakMap<MessagePart, Extract<MessagePart, { type: 'tool_group' }>>();
            const appendToolPart = (toolStep: AgentStep) => upsertToolStep(messageParts, toolStep, partsOrderCounter);
            const completeToolPart = (toolName: string, result: any, invocationId?: string, durationMs?: number) =>
                completeToolPartPipeline(messageParts, toolName, result, invocationId, partsOrderCounter, durationMs);

            let lastSyncTime = -Infinity;
            let lastCompanionEmitTime = 0;

            const syncParts = () => {
                lastSyncTime = performance.now();
                const currentStreamingId = chatSessionCache.getStreamingMsgId(effectiveTurnSessionId);
                if (!currentStreamingId) return;

                const partsCopy = messageParts.map(p => {
                    if (p.type === 'tool_group') {
                        const cached = toolSnapshots.get(p);
                        if (cached && cached.steps.length === p.steps.length &&
                            cached.steps.every((step, index) => step === p.steps[index])) return cached;
                        const snapshot = { ...p, steps: [...p.steps] };
                        toolSnapshots.set(p, snapshot);
                        return snapshot;
                    }
                    return { ...p };
                });

                const liveText = partsCopy.filter(p => p.type === 'text').map(p => p.content || '').join('\n\n');
                const liveThought = partsCopy.filter(p => p.type === 'thought').map(p => p.content || '').join('\n\n');
                const liveSteps = partsCopy.filter(p => p.type === 'tool_group').flatMap(p => p.steps || []);
                // Throttle remote companion mirror serialization to 250ms so local 30fps reveal never stalls
                const nowMs = performance.now();
                if (nowMs - lastCompanionEmitTime >= 250) {
                    lastCompanionEmitTime = nowMs;
                    companionMirror.emitLiveMessage(effectiveTurnSessionId, {
                        id: currentStreamingId,
                        role: 'model',
                        text: liveText,
                        thought: liveThought,
                        parts: partsCopy,
                        steps: liveSteps,
                        isStreaming: true,
                        model: selectedModel,
                    });
                }
                updateTurnSessionHistory(prev => {
                    const idx = prev.findIndex(m => m.id === currentStreamingId);
                    if (idx === -1) return prev;
                    const existing = prev[idx];
                    const knownInterruptKeys = new Set(
                        partsCopy
                            .filter(p => p.type === 'interrupt')
                            .map(p => (p as any).id || `${p.order}:${p.content}`)
                    );
                    const extraInterrupts = (existing.parts || []).filter(p => {
                        if (p.type !== 'interrupt') return false;
                        const k = (p as any).id || `${p.order}:${p.content}`;
                        return !knownInterruptKeys.has(k);
                    });
                    if (extraInterrupts.length > 0) {
                        for (const ip of extraInterrupts) {
                            const ipKey = (ip as any).id || `${ip.order}:${ip.content}`;
                            const alreadyInLocal = messageParts.some(
                                mp => mp.type === 'interrupt' && (((mp as any).id || `${mp.order}:${mp.content}`) === ipKey)
                            );
                            if (!alreadyInLocal) {
                                const syncedOrder = Math.max(ip.order ?? 0, partsOrderCounter.current++);
                                messageParts.push({ ...ip, order: syncedOrder } as any);
                            }
                        }
                    }
                    const mergedParts = extraInterrupts.length > 0
                        ? [...partsCopy, ...extraInterrupts].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
                        : partsCopy;
                    const next = [...prev];
                    next[idx] = {
                        ...existing,
                        text: liveText || existing.text,
                        thought: liveThought || existing.thought,
                        parts: mergedParts,
                        steps: liveSteps,
                    };
                    return next;
                }, true);
            };

            const schedulePartsSync = (immediate = false) => {
                if (immediate) {
                    if (partsSyncTimeout !== null) clearTimeout(partsSyncTimeout);
                    partsSyncTimeout = null;
                    syncParts();
                    return;
                }

                const delay = Math.max(0, STREAM_UI_UPDATE_INTERVAL_MS - (performance.now() - lastSyncTime));
                partsSyncTimeout ??= setTimeout(() => {
                    partsSyncTimeout = null;
                    syncParts();
                }, delay);
            };

            const streamingMsgId = createMessageId('model');
            const streamingMsg: ChatMessage = {
                id: streamingMsgId,
                role: 'model',
                text: '',
                timestamp: Date.now(),
                sequence: getNextMessageSequence(currentHistory),
                steps: [],
                isStreaming: true,
                parts: []
            };

            updateTurnSessionHistory(prev => [...prev, streamingMsg]);
            streamingMsgIdRef.current = streamingMsgId;
            chatSessionCache.setStreamingMsgId(effectiveTurnSessionId, streamingMsgId);
            companionMirror.emitTurnStart(effectiveTurnSessionId, chatIdentity.projectId || '', [...currentHistory, streamingMsg]);
            turnStreamBuffer.reset();

            if (typeof (turnStreamBuffer as any).beginStream === 'function') {
                (turnStreamBuffer as any).beginStream();
            }

            const baseDelta = await computeDeltaContext({
                contextualPrompt,
                modePillar,
                specialistAgentId,
                activeFile: useFileZustandStore.getState().activeFile || '',
                projectPath: projectPath || chatIdentity.location || '',
                sessionId: effectiveTurnSessionId,
                uiState,
                isInitialTurn: effectiveHistory.filter(m => m.id !== userMessageId).length === 0,
                pendingDynamicSkills: pendingDynamicSkillsRef.current,
                pendingDynamicMCP: pendingDynamicMCPRef.current,
                attachments,
            });
            pendingDynamicSkillsRef.current = [];
            pendingDynamicMCPRef.current = [];

            recordEchoUserTurn(effectiveTurnSessionId);
            const echoSystemContext = buildEchoSystemContext(effectiveTurnSessionId, effectiveHistory);
            const delta = [baseDelta, echoSystemContext, extraSystemContext].filter(Boolean).join('\n\n');

            unsubscribe = turnStreamBuffer.subscribe((smoothedParts: any[]) => {
                const toolParts = messageParts.filter(p => p.type === 'tool_group');
                const interruptParts = messageParts.filter(p => p.type === 'interrupt');
                const phaseParts = messageParts.filter(p => p.type === 'phase');

                const renderedParts: MessagePart[] = smoothedParts.map(p => {
                    const rawOrder = p.index ?? 0;
                    let order = partIndexToOrder.get(rawOrder);
                    if (order === undefined) {
                        order = partsOrderCounter.current++;
                        partIndexToOrder.set(rawOrder, order);
                    }
                    const passIndex = partIndexToPassIndex.get(rawOrder) ?? currentPassIndexRef.current;
                    const startTime = partIndexToStartTime.get(rawOrder);
                    const endTime = partIndexToEndTime.get(rawOrder);
                    const durationMs = (startTime && endTime) ? (endTime - startTime) : 0;
                    const durationSec = Math.round(durationMs / 1000);

                    return {
                        type: p.type as any,
                        content: p.content,
                        order: order,
                        passIndex,
                        ...(p.type === 'thought' ? { duration: durationSec } : {})
                    };
                });

                const combined = [...renderedParts, ...toolParts, ...interruptParts, ...phaseParts]
                    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

                messageParts.length = 0;
                messageParts.push(...combined);
                // StreamBuffer.notify() already paces emissions at STREAM_UI_UPDATE_INTERVAL_MS (34ms);
                // sync immediately here to avoid double-throttle beat stutter.
                schedulePartsSync(true);
            });

            const historyToSync = effectiveHistory.filter(m => m.id !== userMessageId);

            const streamResultData = await runTurnStream({
                effectiveTurnSessionId,
                selectedModel,
                availableModels,
                modePillar,
                specialistAgentId,
                uiState,
                contextualPrompt,
                userPrompt: prompt,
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
            });

            usageParsed = streamResultData.usageParsed;

            let finalizedHistory: ChatMessage[] = [];
            let didCompactTurn = false;
            updateTurnSessionHistory(prev => {
                let nextHist = finalizeLocalHistory(prev, streamingMsgId, streamResultData.finalText, streamResultData.streamResult);
                const compMeta = streamResultData.streamResult?.compactionMeta;
                if (streamResultData.streamResult?.didCompact && compMeta?.checkpointText && nextHist.length > RECENT_MESSAGES_PRESERVE + 2) {
                    const keepCount = Math.max(RECENT_MESSAGES_PRESERVE, 6);
                    const recentTail = nextHist.slice(-keepCount);
                    const archivedCount = compMeta.archivedMessageCount || Math.max(0, nextHist.length - recentTail.length);
                    const checkpointMsg = buildCompactionCheckpointChatMessage({
                        checkpointText: compMeta.checkpointText,
                        archivePath: compMeta.archivePath,
                        archivedMessageCount: archivedCount,
                        originalTokens: compMeta.originalTokens || 0,
                        compressedTokens: compMeta.compressedTokens || 0,
                    });
                    nextHist = [checkpointMsg, ...recentTail];
                    didCompactTurn = true;
                }
                finalizedHistory = nextHist;
                return finalizedHistory;
            });

            if (effectiveTurnSessionId && finalizedHistory.length > 0) {
                await persistDisplayedHistory(finalizedHistory, effectiveTurnSessionId, {
                    syncCloud: !isDataCore,
                    isFinal: true,
                    forceTruncate: didCompactTurn,
                });
                companionMirror.pushHistorySnapshot(effectiveTurnSessionId, chatIdentity.projectId || '', finalizedHistory);
                const memRoot = projectPath || chatIdentity.location || '';
                if (!specialistAgentId && !isDataCore && memRoot) {
                    projectMemoryPipeline.scheduleTurnMemoryDistill({
                        projectRoot: memRoot,
                        projectId: chatIdentity.projectId || undefined,
                        sessionId: effectiveTurnSessionId,
                        messages: finalizedHistory,
                    });
                }
            }

            if (effectiveTurnSessionId) {
                chatSessionCache.markSessionCompleted(effectiveTurnSessionId, sessionIdRef.current);
            }

            soundService.playAgentCompleted();
            await new Promise<void>(resolve => setTimeout(resolve, 200));

            if (unsubscribe) unsubscribe();

        } catch (e: any) {
            turnFailed = true;
            companionMirror.emitStreamEvent('error', effectiveTurnSessionId, { error: e?.message || 'Turn failed' });
            await handleTurnError({
                error: e,
                isTimeout: isTimeoutRef.current,
                isStopping: isStoppingRef.current,
                effectiveTurnSessionId,
                streamingMsgIdRef,
                turnStreamBuffer,
                streamedText: '',
                finalizeLocalHistory,
                updateTurnSessionHistory,
                persistDisplayedHistory,
                isDataCore,
                setLoginModalOpen,
            });
        } finally {
            if (partsSyncTimeout !== null) clearTimeout(partsSyncTimeout);
            handleTurnPostProcessing({
                effectiveTurnSessionId,
                sessionIdRef,
                setIsLoading,
                setReasoningText,
                setCloudRunStatus,
                sidebarId,
                isStoppingRef,
                specialistAgentId,
                modePillar,
                chatIdentity,
                activeSessionId,
                refreshUsageSummary,
                unsubscribe,
                turnStreamBuffer,
                pendingCommentsRef,
                popNextQueuedComment,
                handleSend: handleSendRef.current,
                prompt,
                userMessageId,
                autoCommitEnabled,
                autoCommitVCS,
                streamingMsgIdRef,
                preTurnCommitId,
                turnFailed,
            });
        }
    }, [
        activeSessionId,
        adkSessionIdRef,
        sessionIdRef,
        streamingMsgIdRef,
        modePillar,
        applymodePillar,
        specialistAgentId,
        uiState,
        chatIdentity,
        projectPath,
        pendingDynamicSkillsRef,
        pendingDynamicMCPRef,
        selectedModel,
        availableModels,
        sidebarId,
        isDataCore,
        isCommandPanelOpen,
        setIsLoading,
        setReasoningText,
        setLiveTurnUsage,
        setCloudRunStatus,
        setLastHistoryHash,
        setHistoryMismatch,
        lastHistoryHash,
        historyMismatch,
        abortControllerRef,
        isStoppingRef,
        isTimeoutRef,
        lastActivityAtRef,
        refreshUsageSummary,
        persistDisplayedHistory,
        onUpdateHistory,
        pendingCommentsRef,
        popNextQueuedComment,
        autoCommitEnabled,
        autoCommitVCS,
        setLoginModalOpen,
        handleSendRef,
    ]);

    return { processTurn };
}
