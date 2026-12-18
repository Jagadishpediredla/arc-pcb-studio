import { useRef, useEffect, useCallback } from 'react';
import { ChatMessage } from '../../../types';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { AIEvents } from '../../../services/aiEventBus';
import { reportShoppeeAgentFinished } from '../../ArcWorld/storefront/services/shoppeeActivityBus';
import { ModePillarId, SpecialistAgentId } from '../constants/cloudTools';
import { createMessageId } from '../utils/cloudMessageAdapters';
import { getNextMessageSequence } from '../../../utils/chatHistoryUtils';

export interface UseChatTurnControllerOptions {
    isLoading: boolean;
    setIsLoading: (loading: boolean) => void;
    activeSessionId?: string;
    sessionIdRef: React.MutableRefObject<string>;
    adkSessionIdRef: React.MutableRefObject<string | null>;
    sidebarId?: string;
    specialistAgentId?: SpecialistAgentId;
    modePillar: ModePillarId;
    streamBuffer: { subscribe: (fn: (parts: any[]) => void) => () => void };
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
}

export interface UseChatTurnControllerReturn {
    abortControllerRef: React.MutableRefObject<AbortController | null>;
    isStoppingRef: React.MutableRefObject<boolean>;
    isTimeoutRef: React.MutableRefObject<boolean>;
    lastActivityAtRef: React.MutableRefObject<number>;
    stopGeneration: (silent?: boolean, targetSessionId?: string) => void;
}

export function useChatTurnController({
    isLoading,
    setIsLoading,
    activeSessionId,
    sessionIdRef,
    adkSessionIdRef,
    sidebarId,
    specialistAgentId,
    modePillar,
    streamBuffer,
    onUpdateHistory,
}: UseChatTurnControllerOptions): UseChatTurnControllerReturn {
    const abortControllerRef = useRef<AbortController | null>(null);
    const isStoppingRef = useRef<boolean>(false);
    const isTimeoutRef = useRef<boolean>(false);
    const lastActivityAtRef = useRef<number>(Date.now());
    const resetWatchdogRef = useRef<(() => void) | null>(null);

    // Stop generation function (scoped to currently viewed session so other parallel sessions keep running)
    const stopGeneration = useCallback((silent = false, targetSessionId?: string) => {
        const curSess = targetSessionId || activeSessionId || adkSessionIdRef.current;
        const sessionCtrl = curSess ? chatSessionCache.getAbortController(curSess) : null;

        if (sessionCtrl) {
            isStoppingRef.current = true;
            sessionCtrl.abort();
            if (curSess) chatSessionCache.setAbortController(curSess, null);
        } else if (abortControllerRef.current && (!curSess || curSess === activeSessionId)) {
            isStoppingRef.current = true;
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
        }

        if (sidebarId) AIEvents.agentGeneratingStop(sidebarId);
        if (curSess) {
            chatSessionCache.setSessionRunning(curSess, false);
        }
        if (specialistAgentId === 'SHOPPEE' || modePillar === 'SHOPPEE') {
            reportShoppeeAgentFinished();
        }
        if (!curSess || curSess === sessionIdRef.current) {
            setIsLoading(false);
        }
    }, [activeSessionId, adkSessionIdRef, sidebarId, specialistAgentId, modePillar, sessionIdRef, setIsLoading]);

    // Watchdog: If loading for > 180s with no stream updates, force stop to prevent stuck UI
    // Resets every time new content arrives so active tool loops don't get killed
    useEffect(() => {
        if (!isLoading) {
            resetWatchdogRef.current = null;
            return;
        }

        let timer: ReturnType<typeof setTimeout> | null = null;
        const IDLE_TIMEOUT = 180000; // 3 minutes - tools/LLM loops can take time

        const scheduleCheck = (waitMs: number) => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                const elapsed = Date.now() - lastActivityAtRef.current;
                if (elapsed >= IDLE_TIMEOUT) {
                    console.warn('[Chat] Request timed out (180s idle)');
                    const curSess = activeSessionId || adkSessionIdRef.current;
                    const hasActiveController = Boolean(
                        (curSess && chatSessionCache.getAbortController(curSess)) || abortControllerRef.current
                    );
                    isTimeoutRef.current = true;
                    stopGeneration(true);
                    // Only append fallback error if no active processTurn abort controller will trigger handleTurnError
                    if (!hasActiveController) {
                        onUpdateHistory((prev: ChatMessage[]) => [...prev, {
                            id: createMessageId('error'),
                            role: 'model',
                            isError: true,
                            errorMessage: 'Connection timed out: Backend engine did not respond within 180 seconds.',
                            text: 'Connection timed out: Backend engine did not respond within 180 seconds.',
                            timestamp: Date.now(),
                            sequence: getNextMessageSequence(prev),
                        }]);
                    }
                } else {
                    scheduleCheck(Math.max(1000, IDLE_TIMEOUT - elapsed));
                }
            }, waitMs);
        };

        const resetTimer = () => {
            lastActivityAtRef.current = Date.now();
            scheduleCheck(IDLE_TIMEOUT);
        };

        resetWatchdogRef.current = resetTimer;
        resetTimer();

        // Subscribe to stream buffer changes to reset the watchdog
        const unsubscribe = streamBuffer.subscribe(() => {
            resetTimer();
        });

        return () => {
            resetWatchdogRef.current = null;
            if (timer) clearTimeout(timer);
            unsubscribe();
        };
    }, [isLoading, streamBuffer, stopGeneration, onUpdateHistory]);

    return {
        abortControllerRef,
        isStoppingRef,
        isTimeoutRef,
        lastActivityAtRef,
        stopGeneration,
    };
}
