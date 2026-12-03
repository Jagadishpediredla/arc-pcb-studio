import { useCallback } from 'react';
import { ChatMessage, FileNode } from '../../../types';
import { adkClient } from '../../../services/adk/adkClient';
import { localDB } from '../../../database/LocalDB';
import { ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { useFileZustandStore } from '../../../store/FileStore';
import { getCanonicalSessionMeta, normalizeSpecialistKey, subAgentSessionBridge } from '../../../services/agents/orchestration/SubAgentSessionBridge';
import { resetEcadRasterCache } from '../pipeline/deltaContextBuilder';
import { clearLastSavedSessionDiskMarker } from './useChatSessionPersistence';

export interface UseChatMessageOperationsOptions {
    history: ChatMessage[];
    onUpdateHistory: (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void | Promise<void>;
    isDataCore: boolean;
    specialistAgentId?: string;
    localSnapshotKey: string;
    activeSessionId: string;
    localChatProjectId: string;
    chatIdentity: { userId: string; projectId: string; location?: string };
    adkSessionIdRef: React.MutableRefObject<string>;
    fileMetadata: FileNode[];
    onUpdateFile?: (file: string, code: string) => void;
    modePillar?: string;
    deleteSessionDescriptor: (sessionId: string) => Promise<void>;
    setActiveSession: (sessionId: string) => void;
    setSessionDescriptors: React.Dispatch<React.SetStateAction<any[]>>;
    setIsHistoryLoading: React.Dispatch<React.SetStateAction<boolean>>;
    showToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
    persistDisplayedHistory: (history: ChatMessage[], sessionId: string, options?: { syncCloud?: boolean }) => Promise<void>;
    processTurn: (currentHistory: ChatMessage[], prompt: string, userMessageId?: string, overrideSessionId?: string, attachments?: any[]) => Promise<void>;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setReasoningText: React.Dispatch<React.SetStateAction<string>>;
    setCloudRunStatus: React.Dispatch<React.SetStateAction<string>>;
    setShowSessionHistory: React.Dispatch<React.SetStateAction<boolean>>;
}

export interface UseChatMessageOperationsReturn {
    handleDeleteMessage: (id: string) => Promise<void>;
    handleApplyCode: (code: string, language: string) => void;
    clearHistory: () => Promise<void>;
    handleContinue: (messageId: string) => Promise<void>;
    handleUpdateMessage: (id: string, newText: string) => void;
    handleEditLastMessage: (id: string, text: string) => Promise<void>;
    handleRetryMessage: (msg: ChatMessage) => void;
}

export function useChatMessageOperations({
    history,
    onUpdateHistory,
    isDataCore,
    specialistAgentId,
    modePillar,
    localSnapshotKey,
    activeSessionId,
    localChatProjectId,
    chatIdentity,
    adkSessionIdRef,
    fileMetadata,
    onUpdateFile,
    deleteSessionDescriptor,
    setActiveSession,
    setSessionDescriptors,
    setIsHistoryLoading,
    showToast,
    persistDisplayedHistory,
    processTurn,
    setIsLoading,
    setReasoningText,
    setCloudRunStatus,
    setShowSessionHistory,
}: UseChatMessageOperationsOptions): UseChatMessageOperationsReturn {

    const handleDeleteMessage = useCallback(async (id: string) => {
        const previous = history;
        const next = previous.filter(m => m.id !== id);

        // 1. Instant UI update
        onUpdateHistory(next);
        if (next.length === 0) {
            setShowSessionHistory(false);
            setActiveSession('');
        }

        // 2. Async background sync
        (async () => {
            try {
                if (isDataCore) {
                    await localDB.saveChatSnapshot(localSnapshotKey, {
                        session_id: activeSessionId,
                        updated_at: new Date().toISOString(),
                        messages: ensureSequentialHistory(next.filter(m => !m.isStreaming)),
                    }).catch(() => {});
                    return;
                }

                // Cloud session deletion
                const ok = await adkClient.deleteSingleMessage({
                    userId: chatIdentity.userId,
                    projectId: chatIdentity.projectId,
                    clientType: 'desktop',
                }, id, activeSessionId);

                if (!ok) {
                    console.warn('[Session] Failed to delete message from cloud');
                }
            } catch (e) {
                console.error('Delete sync failed:', e);
            }
        })();
    }, [history, onUpdateHistory, isDataCore, localSnapshotKey, activeSessionId, chatIdentity, setShowSessionHistory, setActiveSession]);

    const handleApplyCode = useCallback((code: string, _language: string) => {
        const activeFileName = useFileZustandStore.getState().activeFile;
        const fileExists = activeFileName && fileMetadata.some(f => f.path === activeFileName);
        if (fileExists) {
            window.dispatchEvent(new CustomEvent('app-apply-code', {
                detail: { fileName: activeFileName, code }
            }));
            onUpdateFile?.(activeFileName, code);
        }
    }, [fileMetadata, onUpdateFile]);

    const clearHistory = useCallback(async () => {
        const currentSessionId = activeSessionId;
        const specialist = normalizeSpecialistKey(specialistAgentId || modePillar);
        if (specialist) {
            try {
                // Clear UI immediately & abort any stuck turn without blocking on enqueueTurn
                const canonicalMeta = getCanonicalSessionMeta(specialist);
                if (canonicalMeta) {
                    clearLastSavedSessionDiskMarker(canonicalMeta.sessionId);
                    resetEcadRasterCache(canonicalMeta.sessionId);
                }
                await onUpdateHistory([]);
                const meta = await subAgentSessionBridge.resetSingleSessionInPlace(specialist);
                clearLastSavedSessionDiskMarker(meta.sessionId);
                resetEcadRasterCache(meta.sessionId);
                if (currentSessionId !== meta.sessionId) setActiveSession(meta.sessionId);
                await onUpdateHistory([]);
                await adkClient.clearChatHistory({
                    userId: chatIdentity.userId,
                    projectId: meta.projectId,
                    clientType: 'desktop',
                }, meta.sessionId).catch((e) => console.warn('[Session] ADK chat history reset notice:', e));
                adkSessionIdRef.current = meta.sessionId;
                showToast('Chat cleared', 'success');
            } catch (error) {
                console.error('[Session] Specialist chat reset failed:', error);
                showToast('Could not fully reset the specialist chat', 'error');
            } finally {
                setIsHistoryLoading(false);
            }
            return;
        }
        if (isDataCore) {
            if (activeSessionId) {
                await deleteSessionDescriptor(activeSessionId);
            } else {
                onUpdateHistory([]);
            }
            return;
        }

        if (!currentSessionId) {
            onUpdateHistory([]);
            return;
        }

        try {
            await deleteSessionDescriptor(currentSessionId);
            const sessions = await localDB.listSessions(localChatProjectId);

            // Explicitly reset loading state to prevent "Syncing" hang
            setIsHistoryLoading(false);

            if (sessions.length === 0) {
                setActiveSession('');
                setSessionDescriptors([]);
                onUpdateHistory([]);
                console.log('[Session] Deleted current session. No sessions remain.');
            } else {
                setSessionDescriptors(sessions);
            }
        } catch (err) {
            console.error('[Session] Failed to delete current session:', err);
            showToast('Failed to delete current session', 'error');
            setIsHistoryLoading(false);
        }
    }, [activeSessionId, specialistAgentId, modePillar, isDataCore, chatIdentity, adkSessionIdRef, deleteSessionDescriptor, onUpdateHistory, localChatProjectId, setIsHistoryLoading, setActiveSession, setSessionDescriptors, showToast]);

    const handleContinue = useCallback(async (messageId: string) => {
        if (!activeSessionId) return;

        const interruptedMsg = history.find(m => m.id === messageId);

        const partialFromParts = (interruptedMsg?.parts || [])
            .filter(p => p.type === 'text')
            .map(p => p.content)
            .join('');
        const partial = (partialFromParts || interruptedMsg?.text || '').trim();

        const continuePrompt = partial
            ? `[SYSTEM RESUME]: Your previous response was interrupted before completion. ` +
              `The following is what you had generated so far — do NOT repeat it, ` +
              `just continue the response naturally from where it was cut:\n\n---\n${partial}\n---\n\n` +
              `Continue directly from the last word/sentence above.`
            : '[SYSTEM RESUME]: Your previous response was interrupted. Please complete it now.';

        // 1. Clear interrupted flag locally
        onUpdateHistory(prev => (Array.isArray(prev) ? prev : history).map(m =>
            m.id === messageId ? { ...m, isInterrupted: false } : m
        ));

        // 2. Clear reasoning and set loading
        setIsLoading(true);
        setReasoningText('');
        setCloudRunStatus('waiting_for_llm');

        // 3. Process turn
        await processTurn(history, continuePrompt, undefined, activeSessionId);
    }, [activeSessionId, history, onUpdateHistory, setIsLoading, setReasoningText, setCloudRunStatus, processTurn]);

    const handleUpdateMessage = useCallback((id: string, newText: string) => {
        onUpdateHistory(prev => (Array.isArray(prev) ? prev : history).map(msg => msg.id === id ? { ...msg, text: newText } : msg));
    }, [onUpdateHistory, history]);

    const handleEditLastMessage = useCallback(async (id: string, text: string) => {
        const newHistory = history.filter(msg => msg.id !== id);
        onUpdateHistory(newHistory);

        window.dispatchEvent(new CustomEvent('chat-prefill-input', {
            detail: {
                text,
                replace: true,
                source: 'edit'
            }
        }));

        const effectiveSessionId = adkSessionIdRef.current || activeSessionId;
        if (effectiveSessionId) {
            await persistDisplayedHistory(newHistory, effectiveSessionId, { syncCloud: !isDataCore, forceTruncate: true });
        }
    }, [history, onUpdateHistory, adkSessionIdRef, activeSessionId, persistDisplayedHistory, isDataCore]);

    const handleRetryMessage = useCallback((msg: ChatMessage) => {
        if (msg.role === 'model' && (msg.text || msg.thought || (msg.parts && msg.parts.length > 0))) {
            handleContinue(msg.id);
            return;
        }
        const textToRetry = msg.role === 'user' ? msg.text : [...history].reverse().find(m => m.role === 'user')?.text;
        if (textToRetry) {
            let baseHistory = history;
            if (msg.role === 'model') {
                baseHistory = history.filter(m => m.id !== msg.id);
                onUpdateHistory(baseHistory);
            }
            setIsLoading(true);
            setReasoningText('');
            processTurn(baseHistory, textToRetry, undefined, activeSessionId || undefined);
        }
    }, [history, handleContinue, onUpdateHistory, setIsLoading, setReasoningText, processTurn, activeSessionId]);

    return {
        handleDeleteMessage,
        handleApplyCode,
        clearHistory,
        handleContinue,
        handleUpdateMessage,
        handleEditLastMessage,
        handleRetryMessage,
    };
}
