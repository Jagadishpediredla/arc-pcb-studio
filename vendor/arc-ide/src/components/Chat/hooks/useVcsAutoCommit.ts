import { useCallback, useState } from 'react';
import { ChatMessage, ChatFileDiffStat } from '../../../types';
import { localADK } from '../../../services/local_adk';
import { gitService } from '../../../services/gitService';
import { syncIndexedFiles } from '../../../services/codeIndexSync';
import { codeGraph } from '../../../services/context';
import { getCompatStorage } from '../../../utils/arcStorage';
import { isSpecialistProject, isSpecialistSessionId } from '../../../services/activeSessionConfig';

export interface UseVcsAutoCommitProps {
    projectPath?: string;
    chatIdentity: { userId: string; projectId: string };
    activeSessionId?: string;
    isDataCore: boolean;
    historyRef: React.MutableRefObject<ChatMessage[]>;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    persistDisplayedHistory: (
        messages: ChatMessage[],
        sessionIdOverride?: string,
        options?: { syncCloud?: boolean; isFinal?: boolean }
    ) => Promise<void>;
}

export function useVcsAutoCommit({
    projectPath,
    chatIdentity,
    activeSessionId,
    isDataCore,
    historyRef,
    onUpdateHistory,
    persistDisplayedHistory,
}: UseVcsAutoCommitProps) {
    const [autoCommitEnabled, setAutoCommitEnabled] = useState(true);

    const autoCommitVCS = useCallback(async (
        userMessage: string,
        messageId?: string,
        modelMessageId?: string,
        preTurnCommitIdParam?: string
    ) => {
        try {
            const isSpecialist = isSpecialistProject(chatIdentity.projectId) || isSpecialistSessionId(activeSessionId);
            const resolvedProjectPath = isSpecialist ? '' : (projectPath || getCompatStorage('projectPath') || '');
            if (!resolvedProjectPath) return;

            // Retrieve pre-turn baseline commit from parameter or user message in history
            const preTurnCommitId = preTurnCommitIdParam || historyRef.current.find(m => m.id === messageId)?.commitId;

            const result = await localADK.vcsAutoCommit(resolvedProjectPath, userMessage);

            let turnDiffStats: ChatFileDiffStat[] = [];
            if (result.success && result.snapshotId) {
                const isCommitted = result.committed;
                if (isCommitted) {
                    console.log('[VCS] Auto-committed:', result.snapshotId.substring(0, 8));
                    await syncIndexedFiles(result.changedFiles || [], 'post-commit', resolvedProjectPath);
                    codeGraph.scheduleRebuild(chatIdentity.projectId, resolvedProjectPath);

                    // CONTINUOUS GIT DIFF TRACKING (DeepSeek / Codex style):
                    // Extract exact per-file insertions, deletions, status, and patch
                    try {
                        const rawStats = await gitService.getCommitFiles(result.snapshotId, preTurnCommitId, resolvedProjectPath);
                        const filteredRawStats = (rawStats || []).filter(st => {
                            const norm = (st.path || '').replace(/\\/g, '/');
                            if (norm.split('/').some(s => s.startsWith('.') && s !== '.' && s !== '..' && s !== '.gitignore' && s !== '.env')) return false;
                            if (norm.includes('build/') || norm.endsWith('project.json') || norm.endsWith('configured.json')) return false;
                            return true;
                        });

                        if (filteredRawStats.length > 0) {
                            turnDiffStats = await Promise.all(filteredRawStats.map(async (st) => {
                                let patch = '';
                                try {
                                    patch = await gitService.getCommitFileDiff(result.snapshotId, st.path, preTurnCommitId, resolvedProjectPath);
                                } catch {}
                                const basename = st.path.split(/[/\\]/).pop() || st.path;
                                return {
                                    path: st.path,
                                    basename,
                                    added: st.insertions,
                                    removed: st.deletions,
                                    status: st.status,
                                    diff: patch
                                };
                            }));
                        }
                    } catch (diffErr) {
                        console.warn('[VCS] Failed to get commit diff stats:', diffErr);
                    }
                } else {
                    console.log('[VCS] Working directory clean. Skipping auto-commit.');
                }

                let updatedHistory: ChatMessage[] = [];
                onUpdateHistory(prev => {
                    updatedHistory = prev.map(m => {
                        if (messageId && m.id === messageId) {
                            return { ...m, commitId: m.commitId || preTurnCommitId || result.snapshotId };
                        }
                        if (modelMessageId && m.id === modelMessageId) {
                            return {
                                ...m,
                                commitId: result.snapshotId,
                                ...(turnDiffStats.length > 0 ? { diffStats: turnDiffStats } : {})
                            };
                        }
                        return m;
                    });
                    return updatedHistory;
                });

                if (activeSessionId && updatedHistory.length > 0) {
                    await persistDisplayedHistory(updatedHistory, activeSessionId, { syncCloud: !isDataCore, isFinal: true });
                }
            }
        } catch (e) {
            console.error('[VCS] Auto-commit failed:', e);
        }
    }, [
        projectPath,
        chatIdentity.projectId,
        activeSessionId,
        isDataCore,
        historyRef,
        onUpdateHistory,
        persistDisplayedHistory,
    ]);

    return {
        autoCommitEnabled,
        setAutoCommitEnabled,
        autoCommitVCS,
    };
}
