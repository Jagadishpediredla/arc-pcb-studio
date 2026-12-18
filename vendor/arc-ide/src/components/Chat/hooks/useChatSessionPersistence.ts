import { useCallback, useEffect } from 'react';
import { ChatMessage } from '../../../types';
import { ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { serializeDesktopMessagesForCloud } from '../utils/cloudMessageAdapters';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { localDB } from '../../../database/LocalDB';
import { adkClient } from '../../../services/adk/adkClient';
import { setCloudUsageSummary } from '../../../services/tokenUsageStore';
import { isSpecialistProject } from '../../../services/activeSessionConfig';

const lastSavedSessionDiskMap = new Map<string, string>();

export function clearLastSavedSessionDiskMarker(sessionId?: string): void {
    if (sessionId) {
        lastSavedSessionDiskMap.delete(sessionId);
    } else {
        lastSavedSessionDiskMap.clear();
    }
}

export interface UseChatSessionPersistenceOptions {
    activeSessionId: string;
    localChatProjectId: string;
    localSnapshotKey: string;
    projectPath?: string;
    isDataCore: boolean;
    chatIdentity: { userId: string; projectId: string; location?: string };
    history: ChatMessage[];
    isActive?: boolean;
    isHistoryLoading?: boolean;
    sessionIdRef: React.MutableRefObject<string>;
    historyRef: React.MutableRefObject<ChatMessage[]>;
}

export interface UseChatSessionPersistenceReturn {
    persistDisplayedHistory: (
        messages: ChatMessage[],
        sessionIdOverride?: string,
        options?: { syncCloud?: boolean; isFinal?: boolean }
    ) => Promise<void>;
    refreshUsageSummary: (sessionOverride?: string) => Promise<void>;
}

export function useChatSessionPersistence({
    activeSessionId,
    localChatProjectId,
    localSnapshotKey,
    projectPath,
    isDataCore,
    chatIdentity,
    history,
    isActive,
    isHistoryLoading,
    sessionIdRef,
    historyRef,
}: UseChatSessionPersistenceOptions): UseChatSessionPersistenceReturn {

    const persistDisplayedHistory = useCallback(async (
        messages: ChatMessage[],
        sessionIdOverride?: string,
        options: { syncCloud?: boolean; isFinal?: boolean; forceTruncate?: boolean } = {}
    ) => {
        const targetSessionId = sessionIdOverride || activeSessionId;
        const epochAtStart = targetSessionId ? chatSessionCache.getResetEpoch(targetSessionId) : 0;
        const hasStreaming = messages.some(m => m.isStreaming);

        // Lightweight sequential conversion
        const durableMessages = ensureSequentialHistory(messages.map(m =>
            m.isStreaming && options.isFinal ? { ...m, isStreaming: false, isInterrupted: true } : m
        ));

        if (!targetSessionId || durableMessages.length === 0) return;
        if (chatSessionCache.isSessionResetSince(targetSessionId, epochAtStart)) return;

        // Update RAM cache synchronously for 0ms session switches
        if ((!hasStreaming || !chatSessionCache.isSessionRunning(targetSessionId) || options.isFinal) &&
            chatSessionCache.get(targetSessionId) !== messages) {
            chatSessionCache.set(targetSessionId, messages);
        }

        const snapshotKey = `${localChatProjectId}::${targetSessionId}`;

        if (chatSessionCache.isSessionResetSince(targetSessionId, epochAtStart)) return;
        // Fast path: SQLite snapshot
        await localDB.saveChatSnapshot(snapshotKey, {
            session_id: targetSessionId,
            updated_at: new Date().toISOString(),
            messages: durableMessages,
            forceTruncate: options.forceTruncate,
        }).catch((e) => console.warn('[Session] Durable local save failed:', e));

        // Project-Scoped Storage: Save session history directly inside project directory
        if (options.isFinal || !hasStreaming) {
            if (targetSessionId) {
                const lastMsg = durableMessages[durableMessages.length - 1];
                const sig = `${durableMessages.length}|${lastMsg?.id || ''}|${lastMsg?.text?.length || 0}|${lastMsg?.parts?.length || 0}|${lastMsg?.steps?.length || 0}|${lastMsg?.isError ? 1 : 0}|${lastMsg?.isInterrupted ? 1 : 0}|${lastMsg?.durationMs || 0}`;
                const cachedSave = lastSavedSessionDiskMap.get(targetSessionId);
                const isIdentical = cachedSave === sig;
                if (!isIdentical) {
                    lastSavedSessionDiskMap.set(targetSessionId, sig);
                    try {
                        const { invoke } = await import('@tauri-apps/api/core');
                        const isTargetInProject = Boolean(
                            localChatProjectId &&
                            localChatProjectId !== 'root' &&
                            !localChatProjectId.startsWith('root::') &&
                            !isSpecialistProject(localChatProjectId)
                        );
                        const resolvedPath = isTargetInProject
                            ? (projectPath || (typeof window !== 'undefined' ? (window as any).__arcActiveProjectPath__ || localStorage.getItem('projectPath') : ''))
                            : '';
                        if (chatSessionCache.isSessionResetSince(targetSessionId, epochAtStart)) return;
                        await invoke('session_save_messages', {
                            projectRoot: resolvedPath || null,
                            sessionId: targetSessionId,
                            content: JSON.stringify({
                                sessionId: targetSessionId,
                                projectId: localChatProjectId,
                                updatedAt: new Date().toISOString(),
                                messages: durableMessages
                            }, null, 2)
                        }).catch(() => {});

                        // Keep SQLite message count and session_info.json strictly in sync
                        void localDB.updateSession(targetSessionId, {
                            message_count: durableMessages.length,
                            last_message_at: Date.now()
                        }).catch(() => {});

                        if (resolvedPath) {
                            const normPath = resolvedPath.replace(/\\/g, '/').replace(/\/+$/, '');
                            const infoPath = `${normPath}/.adk/sessions/${targetSessionId}/session_info.json`;
                            invoke<string>('read_file', { path: infoPath }).then(raw => {
                                if (raw) {
                                    const info = JSON.parse(raw);
                                    info.messageCount = durableMessages.length;
                                    info.lastMessageAt = Date.now();
                                    if (!info.name || info.name === 'Conversation' || info.name === 'New Chat') {
                                        const firstUser = durableMessages.find(m => m.role === 'user');
                                        if (firstUser?.text) {
                                            info.name = firstUser.text.trim().split('\n')[0].slice(0, 40);
                                        }
                                    }
                                    invoke('write_file', { path: infoPath, content: JSON.stringify(info, null, 2) }).catch(() => {});
                                }
                            }).catch(() => {});
                        }
                    } catch (_fsErr) {
                        // Non-blocking session file persistence
                    }
                }
            }
        }

        // Skip post-stream hooks if we're in the middle of a stream unless final
        if (hasStreaming && !options.isFinal) return;

        // Completely local-first: consolidated in arc-local.db via localDB

    }, [activeSessionId, chatIdentity.projectId, chatIdentity.userId, isDataCore, localSnapshotKey, localChatProjectId, projectPath]);

    const refreshUsageSummary = useCallback(async (sessionOverride?: string) => {
        if (!chatIdentity.userId) return;
        try {
            const summary = await adkClient.getUsageMe({
                userId: chatIdentity.userId,
                projectId: chatIdentity.projectId,
                location: chatIdentity.location || undefined,
                clientType: 'desktop',
                sessionId: sessionOverride || activeSessionId || undefined,
            });

            setCloudUsageSummary({
                daily: {
                    prompt: summary.daily.prompt_tokens || 0,
                    completion: summary.daily.completion_tokens || 0,
                    total: summary.daily.total_tokens || 0,
                    count: summary.daily.request_count || 0,
                },
                session: {
                    prompt: summary.current_session.prompt_tokens || 0,
                    completion: summary.current_session.completion_tokens || 0,
                    total: summary.current_session.total_tokens || 0,
                    count: summary.current_session.request_count || 0,
                },
                allTime: {
                    prompt: summary.all_time.prompt_tokens || 0,
                    completion: summary.all_time.completion_tokens || 0,
                    total: summary.all_time.total_tokens || 0,
                    count: summary.all_time.request_count || 0,
                },
                byModel: Object.fromEntries(Object.entries(summary.by_model || {}).map(([model, stats]: any) => [model, {
                    prompt: stats.prompt_tokens || 0,
                    completion: stats.completion_tokens || 0,
                    total: stats.total_tokens || 0,
                    count: 0,
                }])),
                quota: {
                    dailyLimit: summary.quota.daily_limit || 2000000,
                    dailyUsed: summary.quota.daily_used || 0,
                    dailyRemaining: summary.quota.daily_remaining || 0,
                    isLimited: !!summary.quota.is_limited,
                    dailyCreditLimit: summary.quota.daily_credit_limit,
                    dailyCreditsUsed: summary.quota.daily_credits_used,
                    dailyCreditsLeft: summary.quota.daily_credits_left,
                    monthlyPool: summary.quota.monthly_pool,
                    weeklyPool: summary.quota.weekly_pool,
                    activePool: summary.quota.active_pool,
                    activeCapacity: summary.quota.active_capacity,
                    weeklyCapacity: summary.quota.weekly_capacity,
                    lastRefill5hr: summary.quota.last_refill_5hr,
                    lastRefillWeekly: summary.quota.last_refill_weekly,
                    planTier: summary.quota.plan_tier,
                },
            });
        } catch (e) {
            console.warn('[Usage] Failed to refresh usage summary:', e);
        }
    }, [activeSessionId, chatIdentity.location, chatIdentity.projectId, chatIdentity.userId]);

    // Usage summary auto-refresh on active session change
    useEffect(() => {
        if (!isActive) return;
        const targetSession = activeSessionId;
        if (!chatIdentity.userId || !chatIdentity.projectId) return;
        if (!targetSession) return;
        refreshUsageSummary(targetSession || undefined);
    }, [activeSessionId, chatIdentity.projectId, chatIdentity.userId, refreshUsageSummary, isActive]);

    // Auto-save: Keep RAM cache hot + debounce SQLite persistence
    useEffect(() => {
        if (!isActive || !activeSessionId || !chatIdentity.projectId) return;
        if (isHistoryLoading) return;

        const cachedNow = chatSessionCache.get(activeSessionId);
        const epochNow = chatSessionCache.getResetEpoch(activeSessionId);
        // If session was explicitly cleared to [] in cache, never let stale React state resurrect it
        if (history.length > 0 && cachedNow && cachedNow.length === 0 && epochNow > 0) {
            return;
        }
        const localTurnOwnsHistory = history.at(-1)?.isStreaming && chatSessionCache.isSessionRunning(activeSessionId);
        if (history.length > 0 && !localTurnOwnsHistory && cachedNow !== history) {
            chatSessionCache.set(activeSessionId, history);
        }
        if (history.length === 0) return;

        const saveTimer = setTimeout(() => {
            if (chatSessionCache.isSessionResetSince(activeSessionId, epochNow)) return;
            const currentCached = chatSessionCache.get(activeSessionId);
            if (currentCached && currentCached.length === 0) return;
            const latest = localTurnOwnsHistory && chatSessionCache.isSessionRunning(activeSessionId)
                ? currentCached
                : history;
            if (latest && latest.length > 0) {
                void persistDisplayedHistory(latest, activeSessionId);
            }
        }, 800);

        return () => clearTimeout(saveTimer);
    }, [history, activeSessionId, chatIdentity.projectId, isHistoryLoading, persistDisplayedHistory, isActive]);

    // Exit flush: save on window beforeunload
    useEffect(() => {
        const flush = () => {
            const sid = sessionIdRef.current;
            if (!sid || historyRef.current.length === 0) return;
            const cached = chatSessionCache.get(sid);
            if (cached && cached.length === 0) return;
            console.log('[Session] Flushing chat state on exit...');
            persistDisplayedHistory(historyRef.current, sid);
        };

        window.addEventListener('beforeunload', flush);
        return () => {
            flush();
            window.removeEventListener('beforeunload', flush);
        };
    }, [persistDisplayedHistory, historyRef, sessionIdRef]);

    return {
        persistDisplayedHistory,
        refreshUsageSummary,
    };
}
