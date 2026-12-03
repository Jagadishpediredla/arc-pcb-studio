import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BuildResult } from '../../types';
import { getCompatStorage } from '../../utils/arcStorage';
import { useFileZustandStore } from '../../store/FileStore';
import { SourceControlCommitSidebar, GitCommit } from './SourceControlCommitSidebar';
import { SourceControlDiffViewer, GitDiffFileStats } from './SourceControlDiffViewer';
import { ConfirmationModal } from '../Modals/ConfirmationModal';

interface GitStatus {
    path: string;
    status: string;
}

interface SourceControlAreaProps {
    buildHistory?: BuildResult[];
    onOpenSnapshot?: (sketch: string, board: string) => void;
    connectedPort?: string | null;
    projectPath?: string;
}

export const SourceControlArea: React.FC<SourceControlAreaProps> = ({
    connectedPort,
    projectPath: propProjectPath,
}) => {
    const fallbackFileDir = useFileZustandStore((state) => {
        const firstKey = Object.keys(state.files)[0];
        if (!firstKey) return '';
        const id = state.files[firstKey]?.id || firstKey;
        const lastSlash = Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'));
        return lastSlash !== -1 ? id.substring(0, lastSlash) : id;
    });
    const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
    const [commits, setCommits] = useState<GitCommit[]>([]);
    const [changedFiles, setChangedFiles] = useState<GitStatus[]>([]);
    const [selectedCommit, setSelectedCommit] = useState<GitCommit | null>(null);
    const [commitFiles, setCommitFiles] = useState<GitDiffFileStats[]>([]);
    const [selectedCommitFile, setSelectedCommitFile] = useState<string | null>(null);
    const [diffContent, setDiffContent] = useState('');
    const [diffMode, setDiffMode] = useState<'commit' | 'current'>('commit');
    const [loading, setLoading] = useState(true);
    const [diffLoading, setDiffLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [commitMessage, setCommitMessage] = useState('');
    const [activeTab, setActiveTab] = useState<'commits' | 'builds'>('commits');
    const [isCommitting, setIsCommitting] = useState(false);
    const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);
    const [isRestoring, setIsRestoring] = useState(false);

    const projectPath = propProjectPath
        || (window as any).__AURA_PROJECT_PATH__
        || getCompatStorage('projectPath')
        || fallbackFileDir
        || '';

    useEffect(() => {
        if (projectPath) {
            void loadGitData();
        } else {
            setLoading(false);
            setIsGitRepo(false);
        }

        const handleGitChange = () => {
            if (projectPath) void loadGitData();
        };

        window.addEventListener('git-commit-created', handleGitChange);
        window.addEventListener('git-repo-initialized', handleGitChange);
        window.addEventListener('git-project-ready', handleGitChange);
        window.addEventListener('vcs-restore', handleGitChange);

        return () => {
            window.removeEventListener('git-commit-created', handleGitChange);
            window.removeEventListener('git-repo-initialized', handleGitChange);
            window.removeEventListener('git-project-ready', handleGitChange);
            window.removeEventListener('vcs-restore', handleGitChange);
        };
    }, [projectPath]);

    const loadGitData = async () => {
        setLoading(true);
        setError(null);
        try {
            const isRepo = await invoke<boolean>('git_is_repo', { projectPath });
            setIsGitRepo(isRepo);
            if (!isRepo) {
                setCommits([]);
                setChangedFiles([]);
                return;
            }
            const [log, status] = await Promise.all([
                invoke<GitCommit[]>('git_log', { projectPath, limit: 50 }),
                invoke<GitStatus[]>('git_status', { projectPath }),
            ]);
            setCommits(log || []);
            setChangedFiles(status || []);
        } catch (e: any) {
            console.error('[VCS] Error loading git data:', e);
            setError(e.message || 'Failed to load git data');
            setIsGitRepo(false);
        } finally {
            setLoading(false);
        }
    };

    const loadCommitFiles = async (commit: GitCommit, mode: 'commit' | 'current') => {
        setSelectedCommit(commit);
        setCommitFiles([]);
        setSelectedCommitFile(null);
        setDiffContent('');
        setDiffLoading(true);
        try {
            const compareToHash = mode === 'current' ? await invoke<string>('git_head', { projectPath }) : undefined;
            const filesInCommit = await invoke<GitDiffFileStats[]>('git_commit_files', {
                projectPath, commitHash: commit.hash, compareToHash,
            });
            setCommitFiles(filesInCommit || []);
            if (!filesInCommit || filesInCommit.length === 0) {
                setDiffContent(mode === 'commit' ? 'No project-file changes in this commit' : 'No project-file differences from current');
                return;
            }
            const initialFile = filesInCommit[0].path;
            setSelectedCommitFile(initialFile);
            const diff = await invoke<string>('git_commit_file_diff', {
                projectPath, commitHash: commit.hash, filePath: initialFile, compareToHash,
            });
            setDiffContent(diff || 'No differences in this file');
        } catch (e: any) {
            console.error('[VCS] Commit file load error:', e);
            setDiffContent(`Error loading commit files: ${e.message || e}`);
        } finally {
            setDiffLoading(false);
        }
    };

    const loadSelectedFileDiff = async (filePath: string) => {
        if (!selectedCommit) return;
        setSelectedCommitFile(filePath);
        setDiffLoading(true);
        setDiffContent('');
        try {
            const compareToHash = diffMode === 'current' ? await invoke<string>('git_head', { projectPath }) : undefined;
            const diff = await invoke<string>('git_commit_file_diff', {
                projectPath, commitHash: selectedCommit.hash, filePath, compareToHash,
            });
            setDiffContent(diff || 'No differences in this file');
        } catch (e: any) {
            console.error('[VCS] File diff error:', e);
            setDiffContent(`Error loading diff: ${e.message || e}`);
        } finally {
            setDiffLoading(false);
        }
    };

    const handleInitRepo = async () => {
        try {
            await invoke('git_init', { projectPath });
            await loadGitData();
        } catch (e: any) {
            setError(e.message);
        }
    };

    const handleCommit = async () => {
        if (!commitMessage.trim()) return;
        setIsCommitting(true);
        try {
            await invoke<string>('git_commit', { projectPath, message: commitMessage.trim() });
            setCommitMessage('');
            await loadGitData();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setIsCommitting(false);
        }
    };

    const handleStash = async () => {
        setIsCommitting(true);
        try {
            await invoke<string>('git_stash', { projectPath, message: commitMessage.trim() || undefined });
            setCommitMessage('');
            await loadGitData();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setIsCommitting(false);
        }
    };

    const handleStashPop = async () => {
        setIsCommitting(true);
        try {
            await invoke<void>('git_stash_pop', { projectPath });
            await loadGitData();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setIsCommitting(false);
        }
    };

    const handleRestore = () => {
        if (!selectedCommit) return;
        setIsRestoreModalOpen(true);
    };

    const confirmRestore = async () => {
        if (!selectedCommit) return;
        setIsRestoring(true);
        try {
            await invoke('git_checkout', { projectPath, commitHash: selectedCommit.hash });
            window.dispatchEvent(new CustomEvent('vcs-restore', { detail: { commitId: selectedCommit.hash } }));
            await loadGitData();
            setSelectedCommit(null);
            setCommitFiles([]);
            setSelectedCommitFile(null);
            setDiffContent('');
            setIsRestoreModalOpen(false);
        } catch (e: any) {
            setError(e.message);
        } finally {
            setIsRestoring(false);
        }
    };

    const toggleDiffMode = async () => {
        const newMode = diffMode === 'commit' ? 'current' : 'commit';
        setDiffMode(newMode);
        if (selectedCommit) await loadCommitFiles(selectedCommit, newMode);
    };

    const formatTime = (timestamp: number) => {
        const date = new Date(timestamp * 1000);
        const diffMs = Date.now() - date.getTime();
        const diffMins = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMs / 3600000);
        const diffDays = Math.floor(diffMs / 86400000);
        if (diffMins < 60) return `${diffMins}m ago`;
        if (diffHours < 24) return `${diffHours}h ago`;
        if (diffDays < 7) return `${diffDays}d ago`;
        return date.toLocaleDateString();
    };

    return (
        <div className="flex flex-1 overflow-hidden h-full bg-app text-text-primary font-sans relative">
            {error && (
                <div className="absolute top-3 right-3 z-50 px-3 py-1.5 rounded-lg bg-status-error-bg text-accent-rose text-xs shadow-popup">
                    {error}
                </div>
            )}
            <SourceControlCommitSidebar
                loading={loading}
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                isGitRepo={isGitRepo}
                commits={commits}
                changedFilesCount={changedFiles.length}
                commitMessage={commitMessage}
                setCommitMessage={setCommitMessage}
                isCommitting={isCommitting}
                selectedCommit={selectedCommit}
                connectedPort={connectedPort}
                onCommit={() => void handleCommit()}
                onStash={() => void handleStash()}
                onStashPop={() => void handleStashPop()}
                onInitRepo={() => void handleInitRepo()}
                onSelectCommit={(commit) => void loadCommitFiles(commit, diffMode)}
                formatTime={formatTime}
            />
            <SourceControlDiffViewer
                selectedCommit={selectedCommit}
                commitFiles={commitFiles}
                selectedCommitFile={selectedCommitFile}
                diffMode={diffMode}
                diffLoading={diffLoading}
                diffContent={diffContent}
                onRestore={() => handleRestore()}
                onToggleDiffMode={() => void toggleDiffMode()}
                onSelectFile={(filePath) => void loadSelectedFileDiff(filePath)}
                formatTime={formatTime}
            />
            <ConfirmationModal
                isOpen={isRestoreModalOpen}
                onClose={() => !isRestoring && setIsRestoreModalOpen(false)}
                onConfirm={() => void confirmRestore()}
                title="Restore Commit"
                message={selectedCommit ? `Reset project files to commit ${selectedCommit.hash.substring(0, 7)}?` : ''}
                note="Uncommitted changes in your working tree will be lost."
                confirmLabel="Restore"
                variant="warning"
                isProcessing={isRestoring}
            />
        </div>
    );
};
