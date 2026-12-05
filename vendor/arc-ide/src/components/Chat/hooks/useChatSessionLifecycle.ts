import React, { useCallback, useEffect, useRef } from 'react';
import { ChatMessage } from '../../../types';
import { chatSessionCache, INITIAL_BOTTOM_WINDOW } from '../../../store/chatSessionCache';
import { localDB } from '../../../database/LocalDB';
import { adkClient } from '../../../services/adk/adkClient';
import { artifactManager } from '../../../services/ArtifactManager';
import { getCompatStorage, setCompatStorage, removeCompatStorage } from '../../../utils/arcStorage';
import { normalizePath } from '../../../utils/pathUtils';
import { getProjectArtifactLabel } from './useChatSessionManager';
import { clearActiveSessionId, isSpecialistProject, resolveActiveSessionId, saveActiveSessionId } from '../../../services/activeSessionConfig';
import { projectMemoryPipeline } from '../../../services/memory';

export interface UseChatSessionLifecycleOptions {
    activeSessionId: string;
    setActiveSessionId: React.Dispatch<React.SetStateAction<string>>;
    adkSessionIdRef: React.MutableRefObject<string>;
    history: ChatMessage[];
    historyRef: React.MutableRefObject<ChatMessage[]>;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    localChatProjectId: string;
    localSnapshotKey: string;
    projectPath?: string;
    propProjectId?: string;
    specialistAgentId?: string;
    isDataCore: boolean;
    isActive?: boolean;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setIsHistoryLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setVisibleWindowCount: (count: number) => void;
    chatIdentity: { userId: string; projectId: string; location?: string };
    setChatIdentity: React.Dispatch<React.SetStateAction<{ userId: string; projectId: string; location: string }>>;
    persistDisplayedHistory: (messages: ChatMessage[], sessionId: string, options?: { syncCloud?: boolean; isFinal?: boolean }) => Promise<void>;
}

export interface UseChatSessionLifecycleReturn {
    setActiveSession: (sessionId: string) => void;
}

export function useChatSessionLifecycle({
    activeSessionId,
    setActiveSessionId,
    adkSessionIdRef,
    history,
    historyRef,
    onUpdateHistory,
    localChatProjectId,
    localSnapshotKey,
    projectPath,
    propProjectId,
    specialistAgentId,
    isDataCore,
    isActive,
    setIsLoading,
    setIsHistoryLoading,
    setVisibleWindowCount,
    chatIdentity,
    setChatIdentity,
    persistDisplayedHistory,
}: UseChatSessionLifecycleOptions): UseChatSessionLifecycleReturn {

    const loadRequestIdRef = useRef<number>(0);
    const lastDispatchedIdentity = useRef<string>('');
    const isNewChatDraftRef = useRef<boolean>(false);

    const setActiveSession = useCallback((sessionId: string) => {
        adkSessionIdRef.current = sessionId;
        setActiveSessionId(sessionId);

        if (sessionId) {
            isNewChatDraftRef.current = false;
            if (typeof window !== 'undefined' && !localChatProjectId.includes('::__') && !sessionId.startsWith('spec_')) {
                (window as any).__arcNewChatRequestedAt__ = 0;
            }
            chatSessionCache.markSessionSeen(sessionId);
            chatSessionCache.setActiveSessionForProject(localChatProjectId, sessionId);
            setIsLoading(chatSessionCache.isSessionRunning(sessionId));
            setVisibleWindowCount(chatSessionCache.getVisibleCount(sessionId, INITIAL_BOTTOM_WINDOW));
        } else {
            setIsLoading(false);
            setVisibleWindowCount(INITIAL_BOTTOM_WINDOW);
        }

        if (!sessionId || isActive) {
            (window as any).__arcActiveSessionId__ = sessionId;
        }
        if (isActive && sessionId && localChatProjectId) {
            void saveActiveSessionId(localChatProjectId, sessionId, projectPath);
            localDB.setActiveSession(localChatProjectId, sessionId).catch(e => {
                console.warn('[Session] Failed to persist active flag:', e);
            });
        }
    }, [localChatProjectId, isActive, adkSessionIdRef, setActiveSessionId, setIsLoading, setVisibleWindowCount, projectPath]);

    // Sync isLoading with currently viewed session's parallel running status
    useEffect(() => {
        const syncRunning = () => {
            if (!activeSessionId) {
                setIsLoading(false);
                return;
            }
            setIsLoading(chatSessionCache.isSessionRunning(activeSessionId));
        };

        syncRunning();
        return chatSessionCache.subscribeStatus(syncRunning);
    }, [activeSessionId, setIsLoading]);

    // Announce session change to the Explorer and other components
    useEffect(() => {
        if (isActive && activeSessionId) {
            if (typeof window !== 'undefined') {
                (window as any).__arcActiveSessionId__ = activeSessionId;
            }
            chatSessionCache.markSessionSeen(activeSessionId);
            window.dispatchEvent(new CustomEvent('arc-switch-session', {
                detail: { sessionId: activeSessionId, projectId: localChatProjectId, source: 'ChatSidebar' }
            }));
        }
    }, [activeSessionId, isActive]);

    // Resolve Identity
    const isSpecialistScope = Boolean(specialistAgentId || isDataCore || isSpecialistProject(localChatProjectId));

    useEffect(() => {
        let canceled = false;

        const resolveIdentity = async () => {
            const userId = getCompatStorage('userId') || 'default';
            if (isSpecialistScope) {
                const isolatedProjectId = localChatProjectId || (specialistAgentId && specialistAgentId !== 'DATACORE' ? `global::__${specialistAgentId.toLowerCase()}__` : 'global::__knowledge__');
                if (!canceled) {
                    setChatIdentity(prev => {
                        if (prev.userId === userId && prev.projectId === isolatedProjectId && prev.location === '') {
                            return prev;
                        }
                        return { userId, projectId: isolatedProjectId, location: '' };
                    });
                }
                return;
            }

            const storedLocation = getCompatStorage('location');
            const storedProjectPath = getCompatStorage('projectPath');
            const resolvedLocation = normalizePath(projectPath || storedProjectPath || storedLocation || '');
            const rawId = propProjectId || (resolvedLocation ? resolvedLocation.split('/').filter(Boolean).pop() : '') || 'root';
            const projectId = rawId;

            if (typeof localStorage !== 'undefined' && isActive) {
                if (projectId) setCompatStorage('projectId', projectId);
                else removeCompatStorage('projectId');
                if (resolvedLocation) setCompatStorage('location', resolvedLocation);
            }

            if (!canceled) {
                setChatIdentity(prev => {
                    if (prev.userId === userId && prev.projectId === projectId && prev.location === resolvedLocation) {
                        return prev;
                    }
                    return { userId, projectId, location: resolvedLocation };
                });
            }
        };

        resolveIdentity();
        return () => {
            canceled = true;
        };
    }, [propProjectId, projectPath, localChatProjectId, specialistAgentId, isSpecialistScope, isActive, setChatIdentity]);

    useEffect(() => {
        if (isSpecialistScope) return;
        const onNewChatDraft = () => {
            isNewChatDraftRef.current = true;
            loadRequestIdRef.current += 1;
        };
        const onSwitchSession = (e: any) => {
            const sid = e?.detail?.sessionId;
            if (sid && !String(sid).startsWith('spec_')) {
                isNewChatDraftRef.current = false;
                if (typeof window !== 'undefined') {
                    (window as any).__arcNewChatRequestedAt__ = 0;
                }
            }
        };
        window.addEventListener('arc-new-chat' as any, onNewChatDraft);
        window.addEventListener('arc-switch-session' as any, onSwitchSession);
        return () => {
            window.removeEventListener('arc-new-chat' as any, onNewChatDraft);
            window.removeEventListener('arc-switch-session' as any, onSwitchSession);
        };
    }, [isSpecialistScope]);

    // --- SESSION INIT: Load authoritative active session from SQLite / boot cache ---
    useEffect(() => {
        if (!isActive) return;
        let canceled = false;

        const initSession = async () => {
            try {
                const recentNewChatReq =
                    typeof window !== 'undefined' &&
                    typeof (window as any).__arcNewChatRequestedAt__ === 'number' &&
                    Date.now() - (window as any).__arcNewChatRequestedAt__ < 3000;
                if (!isSpecialistScope && (isNewChatDraftRef.current || recentNewChatReq)) {
                    onUpdateHistory([]);
                    setActiveSession('');
                    (window as any).__arcChatReady__ = true;
                    return;
                }

                // 1. Authoritative check: read active session from project config (.adk/config.json) / key-value store first (~0-1ms)
                let targetSessionId = (await resolveActiveSessionId(localChatProjectId, projectPath)) ||
                    chatSessionCache.getBootActiveSessionId(localChatProjectId);
                if (canceled) return;

                // Never resurrect a tombstoned/deleted session from boot cache or stale storage
                if (targetSessionId) {
                    const meta = await localDB.getSession(targetSessionId).catch(() => null);
                    if (canceled) return;
                    if (meta?.tombstone === 1) {
                        chatSessionCache.delete(targetSessionId);
                        await clearActiveSessionId(localChatProjectId, targetSessionId, projectPath);
                        const fallback = await localDB.getActiveSession(localChatProjectId).catch(() => null);
                        if (canceled) return;
                        targetSessionId = (fallback?.id && fallback.tombstone !== 1) ? fallback.id : '';
                    }
                }

                if (targetSessionId) {
                    let cached = chatSessionCache.get(targetSessionId);
                    const dbMsgs = await chatSessionCache.loadSessionMessages(
                        targetSessionId,
                        `${localChatProjectId}::${targetSessionId}`,
                        projectPath
                    );
                    if (dbMsgs && dbMsgs.length > (cached?.length || 0)) {
                        cached = dbMsgs;
                        chatSessionCache.set(targetSessionId, dbMsgs);
                    }
                    if (canceled) return;
                    onUpdateHistory(cached || []);
                    setActiveSession(targetSessionId);
                    (window as any).__arcChatReady__ = true;
                    console.log(`[Session] Restored active session: ${targetSessionId} (${cached?.length || 0} msgs)`);
                } else {
                    onUpdateHistory([]);
                    setActiveSession('');
                    (window as any).__arcChatReady__ = true;
                }

                // 2. Background non-blocking bulk sync of SQLite cache without delaying target chat
                void chatSessionCache.hydrateAllFromSQLite();

                // 3. Background Codex 2-phase project memory sync across sibling project chats
                if (!isSpecialistScope && projectPath && localChatProjectId) {
                    projectMemoryPipeline.scheduleStartupMemorySync({
                        projectRoot: projectPath,
                        projectId: localChatProjectId,
                        activeSessionId: targetSessionId || undefined,
                    });
                }
            } catch (e) {
                console.warn('[Session] Failed to load active session:', e);
                (window as any).__arcChatReady__ = true;
            }
        };

        initSession();
        return () => { canceled = true; };
    }, [chatIdentity.projectId, isDataCore, localChatProjectId, isActive, projectPath, onUpdateHistory, setActiveSession]);

    // Session Context Changed & Companion dispatch
    useEffect(() => {
        if (!isActive) return;
        if (typeof localStorage === 'undefined') return;

        if (!isSpecialistScope) {
            if (chatIdentity.userId) setCompatStorage('userId', chatIdentity.userId);
            if (chatIdentity.projectId) setCompatStorage('projectId', chatIdentity.projectId);
            if (chatIdentity.location) setCompatStorage('location', chatIdentity.location);

            if (!isDataCore) {
                if (activeSessionId) {
                    setCompatStorage('activeSessionId', activeSessionId);
                } else {
                    removeCompatStorage('activeSessionId');
                }
            }
        }

        const dispatchKey = `${chatIdentity.userId}:${chatIdentity.projectId}:${chatIdentity.location}:${activeSessionId}`;
        if (lastDispatchedIdentity.current === dispatchKey) return;
        lastDispatchedIdentity.current = dispatchKey;

        window.dispatchEvent(new CustomEvent('arc-session-context-changed', {
            detail: {
                userId: chatIdentity.userId,
                projectId: chatIdentity.projectId,
                location: chatIdentity.location,
                sessionId: activeSessionId,
                specialistAgentId: specialistAgentId || undefined,
            },
        }));

        if (chatIdentity.projectId && activeSessionId) {
            adkClient.sendSystemEvent('desktop_active_state', {
                project_id: chatIdentity.projectId,
                session_id: activeSessionId,
                project_name: getProjectArtifactLabel(chatIdentity.projectId, chatIdentity.location)
            });
        }
    }, [chatIdentity.userId, chatIdentity.projectId, chatIdentity.location, activeSessionId, isDataCore, isActive, isSpecialistScope, specialistAgentId]);

    // Artifact Manager session binding
    useEffect(() => {
        if (!isActive) return;
        artifactManager.setProjectPath(projectPath || null);
        if (!activeSessionId) return;

        artifactManager.bindToSession(activeSessionId).catch((err) => {
            console.warn('[Artifacts] Failed to bind to active session:', err);
        });
    }, [activeSessionId, projectPath, isDataCore, isActive]);

    // ─── LOAD HISTORY (0ms RAM Cache + Silent Background Reconcile) ───
    useEffect(() => {
        if (!isActive || !chatIdentity.projectId || !activeSessionId) {
            setIsHistoryLoading(false);
            return;
        }
        let canceled = false;
        const reqId = ++loadRequestIdRef.current;

        const loadHistory = async () => {
            const meta = await localDB.getSession(activeSessionId).catch(() => null);
            if (canceled || reqId !== loadRequestIdRef.current) return;
            if (meta?.tombstone === 1) {
                chatSessionCache.delete(activeSessionId);
                void clearActiveSessionId(localChatProjectId, activeSessionId, projectPath);
                onUpdateHistory([]);
                setActiveSession('');
                setIsHistoryLoading(false);
                return;
            }
            const cached = chatSessionCache.get(activeSessionId);
            let localLength = cached ? cached.length : 0;

            if (cached !== undefined && !chatSessionCache.isBootPartial(activeSessionId)) {
                if (historyRef.current !== cached) {
                    onUpdateHistory(cached);
                }
                setIsHistoryLoading(false);
            }

            if (localLength === 0 || chatSessionCache.isBootPartial(activeSessionId)) {
                try {
                    const localMsgs = await chatSessionCache.loadSessionMessages(
                        activeSessionId,
                        localSnapshotKey,
                        projectPath
                    );
                    if (canceled || reqId !== loadRequestIdRef.current) return;

                    if (localMsgs.length > 0) {
                        localLength = localMsgs.length;
                        onUpdateHistory(localMsgs);
                    } else if (cached === undefined) {
                        onUpdateHistory([]);
                    }
                } catch (e) {
                    console.warn('[Session] Local snapshot read failed:', e);
                } finally {
                    if (!canceled && reqId === loadRequestIdRef.current) {
                        setIsHistoryLoading(false);
                    }
                }
            }

            // Purely local-first: zero remote cloud sync or background overrides
            if (!canceled && reqId === loadRequestIdRef.current) {
                setIsHistoryLoading(false);
            }
        };

        loadHistory();
        return () => {
            canceled = true;
        };
    }, [chatIdentity.userId, chatIdentity.projectId, activeSessionId, isDataCore, localSnapshotKey, isActive, projectPath, onUpdateHistory, setIsHistoryLoading, historyRef, persistDisplayedHistory]);

    return { setActiveSession };
}
