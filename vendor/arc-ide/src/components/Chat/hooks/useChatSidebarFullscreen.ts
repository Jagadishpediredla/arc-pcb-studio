import { getCanonicalAgentMeta, MAIN_AGENT_META } from '../../../services/agents/canonicalAgentNames';
import { useEffect, useRef, useState } from 'react';
import { ChatMessage } from '../../../types';
import { getAnyPaneFullscreenState, subscribePaneFullscreenState } from '../../../services/fullscreenPaneTracker';
import { getFullscreenChatEnabled, subscribeFullscreenChatPrefs } from '../../../services/fullscreenChatPrefs';
import { mainAgentWakeupBridge } from '../../../services/agents/orchestration/MainAgentWakeupBridge';
import { normalizeSpecialistKey } from '../../../services/agents/orchestration/SubAgentSessionBridge';
import { SpecialistAgentId } from '../constants/cloudTools';

interface UseChatSidebarFullscreenParams {
    isActive: boolean;
    isLoading: boolean;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    isDataCore: boolean;
    specialistAgentId?: SpecialistAgentId;
    activeSessionId: string;
    adkSessionIdRef: React.MutableRefObject<string>;
    sessionIdRef: React.MutableRefObject<string>;
    handleSendRef: React.MutableRefObject<((text: string, blocks?: any[], options?: any) => Promise<void> | void) | null>;
    handleAddToQueue: (text: string, blocks?: any[], opts?: any) => Promise<void> | void;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
}

export function useChatSidebarFullscreen({
    isActive,
    isLoading,
    setIsLoading,
    isDataCore,
    specialistAgentId,
    activeSessionId,
    adkSessionIdRef,
    sessionIdRef,
    handleSendRef,
    handleAddToQueue,
    onUpdateHistory,
}: UseChatSidebarFullscreenParams) {
    const [isPaneFullscreen, setIsPaneFullscreen] = useState<boolean>(
        () => getAnyPaneFullscreenState().isFullscreen
    );
    const [isFullscreenChatEnabled, setIsFullscreenChatEnabled] = useState<boolean>(
        () => getFullscreenChatEnabled()
    );

    useEffect(() => {
        setIsPaneFullscreen(getAnyPaneFullscreenState().isFullscreen);
        setIsFullscreenChatEnabled(getFullscreenChatEnabled());

        const unsubPane = subscribePaneFullscreenState((snapshot) => {
            setIsPaneFullscreen(snapshot.isFullscreen);
        });
        const unsubPref = subscribeFullscreenChatPrefs(() => {
            setIsFullscreenChatEnabled(getFullscreenChatEnabled());
        });

        return () => {
            unsubPane();
            unsubPref();
        };
    }, []);

    const prevIsLoadingForVoiceRef = useRef<boolean>(false);
    useEffect(() => {
        if (isActive && prevIsLoadingForVoiceRef.current && !isLoading && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-voice-turn-idle'));
        }
        prevIsLoadingForVoiceRef.current = isLoading;
    }, [isActive, isLoading]);

    const isLoadingRef = useRef(isLoading);
    isLoadingRef.current = isLoading;
    const handleAddToQueueRef = useRef(handleAddToQueue);
    handleAddToQueueRef.current = handleAddToQueue;

    useEffect(() => {
        if (specialistAgentId || isDataCore || !isActive) return;
        return mainAgentWakeupBridge.registerMainAgent({
            sessionId: activeSessionId || adkSessionIdRef.current || 'main',
            isRunning: () => isLoadingRef.current,
            triggerIdleTurn: async (text: string) => {
                if (handleSendRef.current) {
                    await handleSendRef.current(text);
                }
            },
            queueOrSteerBusyTurn: async (text: string) => {
                if (isLoadingRef.current) {
                    await handleAddToQueueRef.current(text, undefined, { forceImmediate: false });
                } else if (handleSendRef.current) {
                    await handleSendRef.current(text);
                }
            },
        });
    }, [specialistAgentId, isDataCore, isActive, activeSessionId]);

    useEffect(() => {
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (!canonicalKey) return;
        const handleSubagentSessionUpdate = (e: Event) => {
            const detail = (e as CustomEvent)?.detail;
            if (!detail) return;
            if (detail.specialist !== canonicalKey && detail.sessionId !== sessionIdRef.current) {
                return;
            }
            if (Array.isArray(detail.messages)) {
                onUpdateHistory(detail.messages);
            }
            if (typeof detail.isRunning === 'boolean') {
                setIsLoading(detail.isRunning);
            }
        };
        window.addEventListener('arc-subagent-session-updated', handleSubagentSessionUpdate);
        return () => window.removeEventListener('arc-subagent-session-updated', handleSubagentSessionUpdate);
    }, [specialistAgentId, onUpdateHistory]);

    const showFullscreenChatOverlay = Boolean(isActive && isPaneFullscreen && isFullscreenChatEnabled);
    const fullscreenAgentLabel = isDataCore
        ? 'Knowledge'
        : getCanonicalAgentMeta(specialistAgentId)?.displayName || MAIN_AGENT_META.displayName;

    return { showFullscreenChatOverlay, fullscreenAgentLabel };
}
