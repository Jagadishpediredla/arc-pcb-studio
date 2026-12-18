import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChatSession, localDB } from '../../../database/LocalDB';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { clearDraft, getDraftKey } from '../../../store/chatDraftStore';
import { artifactManager } from '../../../services/ArtifactManager';
import { adkClient } from '../../../services/adk/adkClient';
import { ChatMessage } from '../../../types';
import { ChatSessionHistoryGroup } from '../history/ChatSessionHistoryPanel';
import { ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { serializeDesktopMessagesForCloud } from '../utils/cloudMessageAdapters';
import { buildAgentSessionId, clearActiveSessionId, doesSessionBelongToAgent, saveActiveSessionId } from '../../../services/activeSessionConfig';
import { subAgentSessionBridge, CANONICAL_SUBAGENT_SESSIONS, normalizeSpecialistKey } from '../../../services/agents/orchestration/SubAgentSessionBridge';

export interface EnrichedSession extends ChatSession {
    projectRoot?: string | null;
    projectName?: string | null;
}

export const getProjectArtifactLabel = (projectId: string, projectPath?: string): string => {
    if (projectPath) {
        const folder = projectPath.split(/[\\/]/).filter(Boolean).pop();
        if (folder) return folder;
    }
    return projectId || 'root';
};

export interface UseChatSessionManagerProps {
    isActive: boolean;
    isDataCore: boolean;
    specialistAgentId?: string;
    projectPath?: string;
    localChatProjectId: string;
    chatIdentity: { userId: string; projectId: string; location: string };
    activeSessionId: string;
    setActiveSession: (id: string) => void;
    history: ChatMessage[];
    historyRef: React.MutableRefObject<ChatMessage[]>;
    sessionIdRef: React.MutableRefObject<string | undefined>;
    adkSessionIdRef: React.MutableRefObject<string>;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    persistDisplayedHistory: (
        messages: ChatMessage[],
        sessionIdOverride?: string,
        options?: { syncCloud?: boolean; isFinal?: boolean }
    ) => Promise<void>;
    showSessionHistory: boolean;
    setShowSessionHistory: (show: boolean) => void;
    setIsHistoryLoading: (loading: boolean) => void;
    setLastHistoryHash: (hash: string | null) => void;
    setHistoryMismatch: (mismatch: boolean) => void;
    showToast: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export function useChatSessionManager({
    isActive,
    isDataCore,
    specialistAgentId,
    projectPath,
    localChatProjectId,
    chatIdentity,
    activeSessionId,
    setActiveSession,
    history,
    historyRef,
    sessionIdRef,
    adkSessionIdRef,
    onUpdateHistory,
    persistDisplayedHistory,
    showSessionHistory,
    setShowSessionHistory,
    setIsHistoryLoading,
    setLastHistoryHash,
    setHistoryMismatch,
    showToast,
}: UseChatSessionManagerProps) {
    const [sessionDescriptors, setSessionDescriptors] = useState<EnrichedSession[]>([]);
    const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
    const isCreatingSessionRef = useRef(false);

    // Load sessions for THIS agent's context only
    useEffect(() => {
        const loadHistoryData = async () => {
            try {
                const [sessions, sessionInfos] = await Promise.all([
                    localDB.listSessions(localChatProjectId),
                    artifactManager.listSessions(projectPath)
                ]);

                const infoMap = new Map(sessionInfos.map(info => [info.id, info]));
                const enriched: EnrichedSession[] = sessions
                    .filter(s => (s.message_count || 0) > 0 || s.id.startsWith('spec_') || (s.id === activeSessionId && history.length > 0))
                    .map(s => {
                        const info = infoMap.get(s.id);
                        return {
                            ...s,
                            projectRoot: info?.projectRoot ?? null,
                            projectName: info?.projectName ?? null
                        };
                    });

                setSessionDescriptors(enriched);
            } catch (e) {
                console.warn('[SessionHistory] Failed to load history:', e);
            }
        };

        loadHistoryData();
    }, [showSessionHistory, localChatProjectId, projectPath]);

    // Session tracker: Update session metadata (name, count) when messages arrive
    useEffect(() => {
        if (!activeSessionId || history.length === 0) return;
        // Strict guard: ensure history in memory actually belongs to the active session!
        if (sessionIdRef.current && sessionIdRef.current !== activeSessionId) return;

        let isCancelled = false;

        void (async () => {
            try {
                const existingSession = await localDB.getSession(activeSessionId);
                if (isCancelled) return;

                const canonicalKey = normalizeSpecialistKey(specialistAgentId);
                if (canonicalKey || activeSessionId.startsWith('spec_')) {
                    const canonicalName = canonicalKey ? CANONICAL_SUBAGENT_SESSIONS[canonicalKey].name : undefined;
                    await localDB.updateSession(activeSessionId, {
                        ...(existingSession?.is_custom_name !== 1 && canonicalName ? { name: canonicalName } : {}),
                        message_count: history.length,
                        last_message_at: Date.now(),
                    });
                    return;
                }

                // If user gave this session a custom name, NEVER overwrite it!
                if (existingSession?.is_custom_name === 1) {
                    await localDB.updateSession(activeSessionId, {
                        message_count: history.length,
                        last_message_at: Date.now(),
                    });
                    return;
                }

                const updates: Parameters<typeof localDB.updateSession>[1] = {
                    message_count: history.length,
                    last_message_at: Date.now(),
                };

                const currentName = existingSession?.name?.trim();
                const lowerName = (currentName || '').toLowerCase();
                const isDefaultName = !currentName || currentName === 'New Chat' || currentName === 'Conversation' || currentName === 'Untitled' || lowerName === 'hi' || lowerName === 'hello' || lowerName === 'hey';

                if (isDefaultName) {
                    const meaningfulMsg = history.find(m => {
                        if (m.role !== 'user' || !m.text) return false;
                        const lower = m.text.trim().toLowerCase();
                        return lower !== 'hi' && lower !== 'hello' && lower !== 'hey';
                    })?.text || history.find(m => m.role === 'user')?.text;

                    if (meaningfulMsg && meaningfulMsg.trim()) {
                        updates.name = meaningfulMsg.trim().slice(0, 60);
                    }
                }

                await localDB.updateSession(activeSessionId, updates);
                const sessions = await localDB.listSessions(localChatProjectId);
                if (!isCancelled) {
                    setSessionDescriptors(sessions);
                }
            } catch (e) {
                console.warn('[Session] Failed to update session metadata:', e);
            }
        })();

        return () => {
            isCancelled = true;
        };
    }, [history.length, localChatProjectId, activeSessionId]);

    // Group sessions by project
    const groupedSessions = useMemo<ChatSessionHistoryGroup[]>(() => {
        const { bound, otherProject, external } = artifactManager.categorizeSessions(
            sessionDescriptors as any,
            projectPath || null
        );

        const groups: ChatSessionHistoryGroup[] = [];

        if (bound.length > 0) {
            const currentProjectName = (projectPath || '').split(/[\\/]/).filter(Boolean).pop() || 'This Project';
            groups.push({
                id: 'current',
                name: `Current: ${currentProjectName}`,
                sessions: (bound as any[]).sort((a, b) => b.last_message_at - a.last_message_at)
            });
        }

        const projectGroups: Record<string, EnrichedSession[]> = {};
        otherProject.forEach((s: any) => {
            const pName = s.projectName || 'Other Project';
            if (!projectGroups[pName]) projectGroups[pName] = [];
            projectGroups[pName].push(s);
        });

        Object.keys(projectGroups).forEach(pName => {
            groups.push({
                id: `project-${pName}`,
                name: pName,
                sessions: projectGroups[pName].sort((a, b) => b.last_message_at - a.last_message_at)
            });
        });

        if (external.length > 0) {
            groups.push({
                id: 'external',
                name: 'External Sessions',
                sessions: (external as any[]).sort((a, b) => b.last_message_at - a.last_message_at)
            });
        }

        return groups;
    }, [sessionDescriptors, projectPath]);

    // Switch session
    const switchToSession = useCallback(async (sessionId: string, options: { skipSave?: boolean } = {}) => {
        if (!isActive) return;
        if (sessionId === activeSessionId) {
            setShowSessionHistory(false);
            return;
        }

        // Persist target active session immediately
        void saveActiveSessionId(localChatProjectId, sessionId, projectPath);

        const outgoingId = activeSessionId;
        const outgoingHistory = historyRef.current;
        if (!options.skipSave && outgoingHistory.length > 0 && outgoingId) {
            if (!chatSessionCache.isSessionRunning(outgoingId)) {
                chatSessionCache.set(outgoingId, outgoingHistory);
            }
            void persistDisplayedHistory(
                chatSessionCache.get(outgoingId) || outgoingHistory,
                outgoingId,
                { syncCloud: !isDataCore }
            );
        }

        chatSessionCache.markSessionSeen(sessionId);

        adkSessionIdRef.current = sessionId;
        const cachedTarget = chatSessionCache.get(sessionId);
        if (cachedTarget !== undefined) {
            onUpdateHistory(cachedTarget);
            setIsHistoryLoading(false);
        } else {
            onUpdateHistory([]);
            setIsHistoryLoading(true);
            void chatSessionCache
                .loadSessionMessages(sessionId, `${localChatProjectId}::${sessionId}`, projectPath)
                .then((msgs) => {
                    if (sessionIdRef.current === sessionId) {
                        onUpdateHistory(msgs);
                    }
                })
                .finally(() => {
                    if (sessionIdRef.current === sessionId) {
                        setIsHistoryLoading(false);
                    }
                });
        }
        setLastHistoryHash(null);
        setHistoryMismatch(false);
        setActiveSession(sessionId);
        setShowSessionHistory(false);
    }, [isActive, activeSessionId, isDataCore, localChatProjectId, projectPath, onUpdateHistory, setActiveSession, persistDisplayedHistory, historyRef, sessionIdRef, setIsHistoryLoading, setLastHistoryHash, setHistoryMismatch, setShowSessionHistory]);

    // Specialist Scope Guard — strictly enforces ONE persistent canonical session per sub-agent
    useEffect(() => {
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (!canonicalKey) return;
        let isCancelled = false;

        const validateSpecialistSession = async () => {
            try {
                const { meta, messages } = await subAgentSessionBridge.getSessionMessages(canonicalKey);
                if (isCancelled) return;

                if (activeSessionId !== meta.sessionId) {
                    chatSessionCache.set(meta.sessionId, messages);
                    onUpdateHistory(messages);
                    setActiveSession(meta.sessionId);
                    void saveActiveSessionId(meta.projectId, meta.sessionId, undefined);
                    return;
                }

                if (historyRef.current.length === 0 && messages.length > 0) {
                    chatSessionCache.set(meta.sessionId, messages);
                    onUpdateHistory(messages);
                }
            } catch (err) {
                console.warn('[ChatSidebar] Specialist single-session validation error:', err);
            }
        };

        validateSpecialistSession();
        return () => { isCancelled = true; };
    }, [specialistAgentId, localChatProjectId, activeSessionId, onUpdateHistory, setActiveSession, historyRef]);

    // Listen for session switch events
    useEffect(() => {
        if (!isActive) return;

        const handleSwitchSession = (e: any) => {
            const { sessionId, source } = e.detail || {};
            if (sessionId && source !== 'ChatSidebar') {
                const canonicalKey = normalizeSpecialistKey(specialistAgentId);
                if (canonicalKey) {
                    const targetPid = (e.detail?.projectId || '').toLowerCase();
                    const sid = (sessionId || '').toLowerCase();
                    const belongsToSpecialist = sessionDescriptors.some(s => s.id === sessionId) ||
                        targetPid === localChatProjectId.toLowerCase() ||
                        sid.includes(`spec_${canonicalKey.toLowerCase()}_`);
                    if (!belongsToSpecialist) return;
                    switchToSession(CANONICAL_SUBAGENT_SESSIONS[canonicalKey].sessionId);
                    return;
                }

                if (!specialistAgentId) {
                    const targetPid = (e.detail?.projectId || '').toLowerCase();
                    const sid = (sessionId || '').toLowerCase();
                    const isSpecialistSession = sid.startsWith('spec_') ||
                        targetPid.includes('::__') ||
                        targetPid.startsWith('global::__') ||
                        sid.includes('shoppee') || sid.includes('pico') || sid.includes('office') || sid.includes('knowledge');
                    if (isSpecialistSession) return;
                }

                switchToSession(sessionId);
            }
        };

        window.addEventListener('arc-switch-session' as any, handleSwitchSession);
        return () => window.removeEventListener('arc-switch-session' as any, handleSwitchSession);
    }, [switchToSession, isActive, specialistAgentId, sessionDescriptors, localChatProjectId]);

    // Rename session strictly by unique session id
    const handleRenameSession = useCallback(async (sessionId: string, newName: string) => {
        const trimmed = newName.trim();
        if (!trimmed || !sessionId) {
            setEditingSessionId(null);
            return;
        }

        setSessionDescriptors(prev => prev.map(s => s.id === sessionId ? { ...s, name: trimmed, is_custom_name: 1 } : s));
        setEditingSessionId(null);

        try {
            await localDB.updateSession(sessionId, { name: trimmed, is_custom_name: 1 });

            try {
                const { invoke } = await import('@tauri-apps/api/core');
                await invoke('session_set_name', {
                    sessionId,
                    name: trimmed,
                    isCustom: true,
                    projectRoot: projectPath || null,
                }).catch(() => null);
            } catch {}

            if (!isDataCore) {
                await adkClient.createChatSession({
                    userId: chatIdentity.userId,
                    projectId: chatIdentity.projectId,
                    clientType: 'desktop'
                }, sessionId, trimmed).catch(() => {});
            }

            window.dispatchEvent(new CustomEvent('arc-session-renamed', { detail: { sessionId, name: trimmed } }));
            console.log(`[Session] Renamed ${sessionId} to "${trimmed}"`);
        } catch (err) {
            console.warn('[Session] Rename failed:', err);
            localDB.listSessions(localChatProjectId).then(setSessionDescriptors).catch(() => {});
        }
    }, [localChatProjectId, projectPath, isDataCore, chatIdentity]);

    // Listen for session renamed event
    useEffect(() => {
        const handleSessionRenamed = (e: any) => {
            const { sessionId, name } = e.detail || {};
            if (sessionId && name) {
                setSessionDescriptors(prev => prev.map(s => s.id === sessionId ? { ...s, name, is_custom_name: 1 } : s));
            }
        };
        window.addEventListener('arc-session-renamed', handleSessionRenamed);
        return () => window.removeEventListener('arc-session-renamed', handleSessionRenamed);
    }, []);

    // Listen for session deleted events (e.g. from SessionExplorer) so deleted chats never stay mounted
    useEffect(() => {
        const handleSessionDeleted = (e: any) => {
            const deletedId = e.detail?.sessionId;
            if (!deletedId) return;
            setSessionDescriptors(prev => prev.filter(s => s.id !== deletedId));
            if (deletedId === activeSessionId || deletedId === sessionIdRef.current) {
                chatSessionCache.delete(deletedId);
                void clearActiveSessionId(localChatProjectId, deletedId, projectPath);
                const remaining = sessionDescriptors.filter(s => s.id !== deletedId);
                if (remaining.length > 0) {
                    switchToSession(remaining[0].id, { skipSave: true }).catch(() => {});
                } else {
                    adkSessionIdRef.current = '';
                    if (typeof window !== 'undefined' && !specialistAgentId && !isDataCore) {
                        (window as any).__arcActiveSessionId__ = '';
                    }
                    setActiveSession('');
                    onUpdateHistory([]);
                }
            }
        };
        window.addEventListener('arc-session-deleted', handleSessionDeleted);
        return () => window.removeEventListener('arc-session-deleted', handleSessionDeleted);
    }, [activeSessionId, sessionIdRef, localChatProjectId, projectPath, sessionDescriptors, switchToSession, adkSessionIdRef, setActiveSession, onUpdateHistory]);

    // Delete session
    const deleteSessionDescriptor = useCallback(async (sessionId: string) => {
        chatSessionCache.delete(sessionId);
        clearDraft(getDraftKey(undefined, sessionId));

        const originalSessions = [...sessionDescriptors];
        setSessionDescriptors(prev => prev.filter(s => s.id !== sessionId));

        if (sessionId === activeSessionId) {
            const remaining = originalSessions.filter(s => s.id !== sessionId);
            if (remaining.length > 0) {
                switchToSession(remaining[0].id, { skipSave: true }).catch(() => {});
            } else {
                adkSessionIdRef.current = '';
                if (typeof window !== 'undefined' && !specialistAgentId && !isDataCore) {
                    (window as any).__arcActiveSessionId__ = '';
                }
                setActiveSession('');
                onUpdateHistory([]);
            }
        }

        showToast(isDataCore ? 'Knowledge Base session deleted' : 'Session deleted', 'success');

        (async () => {
            try {
                await clearActiveSessionId(localChatProjectId, sessionId, projectPath);
                await localDB.markSessionDeleted(sessionId);
                await localDB.clearSessionData(localChatProjectId, sessionId).catch(e => console.warn('[Session] Local clear failed:', e));
                artifactManager.setProjectPath(projectPath || null);
                await artifactManager.deleteSession(sessionId).catch(e => console.warn('[Artifacts] Delete failed:', e));

                if (!isDataCore) {
                    await adkClient.deleteChatSession({
                        userId: chatIdentity.userId,
                        projectId: chatIdentity.projectId,
                        clientType: 'desktop'
                    }, sessionId).catch(e => console.warn('[Session] Remote delete failed:', e));

                    await adkClient.clearVoiceHistory({
                        userId: chatIdentity.userId,
                        projectId: chatIdentity.projectId,
                        clientType: 'desktop'
                    }, sessionId).catch(e => console.warn('[Session] Voice history clear failed:', e));
                }

                console.log(`[Session] Deleted ${sessionId} successfully in background`);
            } catch (err) {
                console.error('[Session] Background delete failed:', err);
            }
        })();
    }, [sessionDescriptors, activeSessionId, switchToSession, setActiveSession, onUpdateHistory, showToast, isDataCore, localChatProjectId, projectPath, chatIdentity]);

    // Ensure session artifacts
    const ensureSessionArtifacts = useCallback(async (sessionId: string) => {
        try {
            await artifactManager.bindToSession(sessionId);
            artifactManager.setProjectPath(projectPath || null);
            await artifactManager.ensureSessionScaffold(getProjectArtifactLabel(chatIdentity.projectId, projectPath));
        } catch (err) {
            console.warn('[Artifacts] Failed to scaffold session artifacts:', err);
        }
    }, [projectPath, chatIdentity.projectId]);

    // Create new session - Clears UI into a fresh draft without persisting an empty session to DB/disk.
    // The session is strictly created only when the user sends their first message.
    const createNewSession = useCallback(async (forcedProjectId?: string, preserveCommandPanel?: boolean, forceFromExternalEvent?: boolean) => {
        if (!isActive && !forceFromExternalEvent) return;

        // Sub-agents strictly use a single persistent conversation slate—never spawn additional sessions
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (canonicalKey) {
            if (forceFromExternalEvent) return;
            const meta = await subAgentSessionBridge.ensureSingleSession(canonicalKey);
            if (activeSessionId !== meta.sessionId) {
                setActiveSession(meta.sessionId);
            }
            setShowSessionHistory(false);
            showToast(`${meta.name} uses a single persistent session`, 'info');
            return;
        }

        if (isCreatingSessionRef.current) return;

        const targetProjectId = forcedProjectId !== undefined ? forcedProjectId : localChatProjectId;
        if (typeof window !== 'undefined' && !specialistAgentId && !isDataCore) {
            (window as any).__arcNewChatRequestedAt__ = Date.now();
            (window as any).__arcActiveSessionId__ = '';
        }

        if (history.length === 0 && !activeSessionId) {
            setShowSessionHistory(false);
            if (!forceFromExternalEvent) {
                window.dispatchEvent(new CustomEvent('arc-new-chat', {
                    detail: { projectId: targetProjectId, sessionId: '', origin: 'ChatSidebar', preserveCommandPanel }
                }));
            }
            return;
        }

        isCreatingSessionRef.current = true;

        if (!isDataCore && history.length > 0 && activeSessionId) {
            adkClient.saveChatHistory({
                userId: chatIdentity.userId,
                projectId: chatIdentity.projectId,
                clientType: 'desktop',
            }, serializeDesktopMessagesForCloud(ensureSequentialHistory(history)), activeSessionId)
                .catch(err => console.warn('[Session] Pre-create cloud save failed:', err));
        }

        // Clear message history in UI
        onUpdateHistory([]);
        setIsHistoryLoading(false);
        setLastHistoryHash(null);
        setHistoryMismatch(false);

        // Reset active session ID in memory & clear active pointer so initSession won't resurrect the old chat
        adkSessionIdRef.current = '';
        setActiveSession('');
        chatSessionCache.setActiveSessionForProject(localChatProjectId, '');
        if (targetProjectId && targetProjectId !== localChatProjectId) {
            chatSessionCache.setActiveSessionForProject(targetProjectId, '');
        }
        void clearActiveSessionId(targetProjectId || localChatProjectId, undefined, projectPath);
        setShowSessionHistory(false);

        if (!forceFromExternalEvent) {
            window.dispatchEvent(new CustomEvent('arc-new-chat', {
                detail: { projectId: targetProjectId, sessionId: '', origin: 'ChatSidebar', preserveCommandPanel }
            }));
        }

        setTimeout(() => { isCreatingSessionRef.current = false; }, 300);
    }, [isActive, isDataCore, specialistAgentId, history, chatIdentity, activeSessionId, localChatProjectId, projectPath, onUpdateHistory, setIsHistoryLoading, setLastHistoryHash, setHistoryMismatch, adkSessionIdRef, setActiveSession, setShowSessionHistory, showToast]);

    // Listen for arc-new-chat (strictly on the main Arc Agent sidebar — never disturb sub-agents)
    useEffect(() => {
        const handleNewChat = (e: CustomEvent) => {
            if ((e as any).detail?.origin === 'ChatSidebar') return;
            if (normalizeSpecialistKey(specialistAgentId) || isDataCore) return;
            const rawPid = e.detail?.projectId;
            createNewSession(rawPid && typeof rawPid === 'string' ? rawPid : localChatProjectId, e.detail?.preserveCommandPanel, true);
        };
        window.addEventListener('arc-new-chat' as any, handleNewChat);
        return () => window.removeEventListener('arc-new-chat' as any, handleNewChat);
    }, [createNewSession, specialistAgentId, isDataCore, localChatProjectId]);

    // Ensure session for voice
    const ensureSessionForVoice = useCallback(async (): Promise<string> => {
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (canonicalKey) {
            const meta = await subAgentSessionBridge.ensureSingleSession(canonicalKey);
            if (activeSessionId !== meta.sessionId) setActiveSession(meta.sessionId);
            return meta.sessionId;
        }
        if (activeSessionId) return activeSessionId;

        const nextSession = buildAgentSessionId(specialistAgentId, isDataCore);
        await localDB.createSession({ id: nextSession, project_id: localChatProjectId, name: 'Voice Session' });
        await artifactManager.createSession(projectPath || undefined, nextSession);
        void saveActiveSessionId(localChatProjectId, nextSession, projectPath);
        adkSessionIdRef.current = nextSession;
        await localDB.setActiveSession(localChatProjectId, nextSession);
        setActiveSession(nextSession);
        await ensureSessionArtifacts(nextSession);

        const sessions = await localDB.listSessions(localChatProjectId);
        setSessionDescriptors(sessions);
        console.log(`[Session] Created session for voice mode: ${nextSession}`);
        return nextSession;
    }, [activeSessionId, specialistAgentId, isDataCore, localChatProjectId, projectPath, setActiveSession, ensureSessionArtifacts]);

    // Ensure session for context
    const ensureSessionForContext = useCallback(async (nameSeed: string): Promise<string> => {
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (canonicalKey) {
            const meta = await subAgentSessionBridge.ensureSingleSession(canonicalKey);
            if (activeSessionId !== meta.sessionId) setActiveSession(meta.sessionId);
            return meta.sessionId;
        }
        if (activeSessionId) return activeSessionId;

        const nextSession = buildAgentSessionId(specialistAgentId, isDataCore);
        await localDB.createSession({ id: nextSession, project_id: localChatProjectId, name: (nameSeed || 'New Chat').slice(0, 60) || 'New Chat' });
        await artifactManager.createSession(projectPath || undefined, nextSession);
        void saveActiveSessionId(localChatProjectId, nextSession, projectPath);
        adkSessionIdRef.current = nextSession;
        await localDB.setActiveSession(localChatProjectId, nextSession);
        setActiveSession(nextSession);
        await ensureSessionArtifacts(nextSession);

        const sessions = await localDB.listSessions(localChatProjectId);
        setSessionDescriptors(sessions);
        console.log(`[Session] Created session for context: ${nextSession}`);
        return nextSession;
    }, [activeSessionId, specialistAgentId, isDataCore, localChatProjectId, projectPath, setActiveSession, ensureSessionArtifacts]);

    // Ensure active session ID
    const ensureActiveSessionId = useCallback(async (nameSeed?: string): Promise<string> => {
        const canonicalKey = normalizeSpecialistKey(specialistAgentId);
        if (canonicalKey) {
            const meta = await subAgentSessionBridge.ensureSingleSession(canonicalKey);
            if (activeSessionId !== meta.sessionId) setActiveSession(meta.sessionId);
            return meta.sessionId;
        }
        const existing = adkSessionIdRef.current || activeSessionId;
        if (existing) return existing;
        return await ensureSessionForContext((nameSeed || 'New Chat').slice(0, 60) || 'New Chat');
    }, [adkSessionIdRef, activeSessionId, specialistAgentId, setActiveSession, ensureSessionForContext]);

    return {
        sessionDescriptors,
        setSessionDescriptors,
        editingSessionId,
        setEditingSessionId,
        groupedSessions,
        switchToSession,
        handleRenameSession,
        deleteSessionDescriptor,
        createNewSession,
        ensureSessionForVoice,
        ensureSessionForContext,
        ensureActiveSessionId,
        ensureSessionArtifacts,
    };
}
