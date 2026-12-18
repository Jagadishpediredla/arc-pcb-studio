import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChatMessage } from '../../../types';
import { gitService } from '../../../services/gitService';
import { localDB } from '../../../database/LocalDB';
import { getCompatStorage } from '../../../utils/arcStorage';
import { ensureSequentialHistory, getStableMessageSequence } from '../../../utils/chatHistoryUtils';

export interface UseTurnCheckpointRestoreProps {
    projectPath?: string;
    history: ChatMessage[];
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    activeSessionId?: string;
    localSnapshotKey: string;
    isDataCore: boolean;
    chatIdentity?: { userId: string; projectId: string };
    restoreInProgressRef: React.MutableRefObject<boolean>;
    showConfirm: (
        title: string,
        message: string,
        onConfirm: () => void | Promise<void>,
        type?: 'danger' | 'warning' | 'info',
        note?: string
    ) => void;
    showToast: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export function useTurnCheckpointRestore({
    projectPath,
    history,
    onUpdateHistory,
    activeSessionId,
    localSnapshotKey,
    restoreInProgressRef,
    showConfirm,
    showToast,
}: UseTurnCheckpointRestoreProps) {
    const handleRestore = useCallback(async (targetMessageId: string, commitId?: string) => {
        if (!targetMessageId) return;

        const historyIndex = history.findIndex(m => m.id === targetMessageId);
        if (historyIndex === -1) {
            showToast('Restore point not found in chat history', 'error');
            return;
        }

        const resolvedProjectPath = projectPath || getCompatStorage('projectPath') || '';
        const targetMessage = history[historyIndex];
        let effectiveCommitId = commitId || targetMessage?.commitId;

        // Fallback to prior message commit or git HEAD
        if (!effectiveCommitId) {
            const prevWithCommit = [...history.slice(0, historyIndex)].reverse().find(m => m.commitId);
            if (prevWithCommit?.commitId) {
                effectiveCommitId = prevWithCommit.commitId;
            } else if (resolvedProjectPath) {
                try {
                    effectiveCommitId = await invoke<string>('git_head', { projectPath: resolvedProjectPath });
                } catch (err) {
                    console.warn('[VCS] Could not get git HEAD:', err);
                }
            }
        }

        // 1. Calculate chat messages going back
        const laterMessages = history.slice(historyIndex);
        const msgCount = laterMessages.length;

        // 2. Calculate file changes from turn diffStats and Git diff
        const fileMap = new Map<string, { added: number; removed: number }>();
        for (const msg of laterMessages) {
            if (Array.isArray(msg.diffStats)) {
                for (const stat of msg.diffStats) {
                    const existing = fileMap.get(stat.path) || { added: 0, removed: 0 };
                    existing.added += (stat.added || 0);
                    existing.removed += (stat.removed || 0);
                    fileMap.set(stat.path, existing);
                }
            }
        }

        let fileCount = fileMap.size;
        let linesAdded = 0;
        let linesRemoved = 0;
        fileMap.forEach(f => {
            linesAdded += f.added;
            linesRemoved += f.removed;
        });

        // Query live Git commit comparison if git repo is accessible
        if (resolvedProjectPath && effectiveCommitId) {
            try {
                const headHash = await invoke<string>('git_head', { projectPath: resolvedProjectPath }).catch(() => '');
                if (headHash && headHash !== effectiveCommitId) {
                    const gitDiffs = await gitService.getCommitFiles(headHash, effectiveCommitId, resolvedProjectPath);
                    if (gitDiffs && gitDiffs.length > 0) {
                        fileCount = gitDiffs.length;
                        linesAdded = gitDiffs.reduce((sum, d) => sum + (d.insertions || 0), 0);
                        linesRemoved = gitDiffs.reduce((sum, d) => sum + (d.deletions || 0), 0);
                    }
                }
            } catch {}
        }

        // 3. Build informative confirmation dialog (Chat only vs Files + Chat)
        const hasFileChanges = fileCount > 0;
        const confirmTitle = hasFileChanges ? 'Rollback Version & Files' : 'Rollback Chat History';
        const confirmMessage = hasFileChanges
            ? `Revert ${msgCount} message${msgCount === 1 ? '' : 's'} and restore ${fileCount} project file${fileCount === 1 ? '' : 's'}?`
            : `Revert ${msgCount} message${msgCount === 1 ? '' : 's'} back to this turn?`;

        const confirmNote = hasFileChanges
            ? `${fileCount} file${fileCount === 1 ? '' : 's'} changed (+${linesAdded} / -${linesRemoved} lines). Files will be reset to this turn.`
            : `Chat only: ${msgCount} message${msgCount === 1 ? '' : 's'} will be removed. No project files will be modified.`;

        showConfirm(
            confirmTitle,
            confirmMessage,
            async () => {
                try {
                    const baseTruncatedHistory = history.slice(0, historyIndex + 1).map((msg, idx) => ({
                        ...msg,
                        isStreaming: false,
                        sequence: getStableMessageSequence(msg, idx),
                    }));

                    const prefillSourceMessage = targetMessage?.role === 'user'
                        ? targetMessage
                        : [...baseTruncatedHistory].reverse().find(m => m.role === 'user') || null;

                    const restoredPrompt = String(prefillSourceMessage?.text || '');
                    const truncatedHistory = ensureSequentialHistory(
                        prefillSourceMessage
                            ? baseTruncatedHistory.filter(msg => msg.id !== prefillSourceMessage.id)
                            : baseTruncatedHistory
                    );

                    restoreInProgressRef.current = true;

                    // 100% Local Git Hard Reset (if files involved and commit found)
                    if (hasFileChanges && resolvedProjectPath && effectiveCommitId) {
                        console.log(`[VCS] Restoring to commit: ${effectiveCommitId.substring(0, 7)}`);
                        await gitService.rollbackToCommit(resolvedProjectPath, effectiveCommitId);
                        window.dispatchEvent(new CustomEvent('vcs-restore', { detail: { commitId: effectiveCommitId } }));
                        window.dispatchEvent(new CustomEvent('git-commit-created', { detail: { hash: effectiveCommitId, message: 'Rollback' } }));
                    }

                    // 100% Local Chat History Update
                    onUpdateHistory(truncatedHistory);

                    // 100% Local SQLite Save (forceTruncate guarantees persisted reduction)
                    if (activeSessionId) {
                        await localDB.saveChatSnapshot(localSnapshotKey, {
                            session_id: activeSessionId,
                            updated_at: new Date().toISOString(),
                            messages: truncatedHistory,
                            forceTruncate: true,
                        }).catch(e => console.warn('[Session] Save failed during restore:', e));
                    }

                    // Restore prompt with interactive nodes into chat input box
                    if (restoredPrompt.trim()) {
                        window.dispatchEvent(new CustomEvent('chat-prefill-input', {
                            detail: {
                                text: restoredPrompt,
                                blocks: prefillSourceMessage?.blocks,
                                replace: true,
                                source: 'restore',
                                commitId: effectiveCommitId,
                            }
                        }));
                    }

                    console.log('[VCS] Rollback completed locally');
                    showToast(
                        hasFileChanges && effectiveCommitId
                            ? `Restored to ${effectiveCommitId.substring(0, 7)} (${fileCount} files)`
                            : `Reverted ${msgCount} message${msgCount === 1 ? '' : 's'}`,
                        'success'
                    );
                } catch (e: any) {
                    console.error('[VCS] Restore error:', e?.message || e);
                    showToast(`Could not restore: ${e?.message || 'Unknown error'}`, 'error');
                } finally {
                    restoreInProgressRef.current = false;
                }
            },
            'warning',
            confirmNote
        );
    }, [
        projectPath,
        history,
        onUpdateHistory,
        activeSessionId,
        localSnapshotKey,
        restoreInProgressRef,
        showConfirm,
        showToast,
    ]);

    return {
        handleRestore,
    };
}
