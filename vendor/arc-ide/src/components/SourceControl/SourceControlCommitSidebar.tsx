import React from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
const CompilationHistory = React.lazy(() => import('../Tools/CompilationHistory').then(m => ({ default: m.CompilationHistory })));

export interface GitCommitStats {
    insertions: number;
    deletions: number;
    files_changed: number;
}

export interface GitCommit {
    hash: string;
    message: string;
    author: string;
    date: string;
    timestamp: number;
    stats?: GitCommitStats | null;
}

interface SourceControlCommitSidebarProps {
    loading: boolean;
    activeTab: 'commits' | 'builds';
    setActiveTab: (tab: 'commits' | 'builds') => void;
    isGitRepo: boolean | null;
    commits: GitCommit[];
    changedFilesCount: number;
    commitMessage: string;
    setCommitMessage: (msg: string) => void;
    isCommitting: boolean;
    selectedCommit: GitCommit | null;
    connectedPort?: string | null;
    onCommit: () => void;
    onStash: () => void;
    onStashPop: () => void;
    onInitRepo: () => void;
    onSelectCommit: (commit: GitCommit) => void;
    formatTime: (timestamp: number) => string;
}

export const SourceControlCommitSidebar: React.FC<SourceControlCommitSidebarProps> = ({
    loading,
    activeTab,
    setActiveTab,
    isGitRepo,
    commits,
    changedFilesCount,
    commitMessage,
    setCommitMessage,
    isCommitting,
    selectedCommit,
    connectedPort,
    onCommit,
    onStash,
    onStashPop,
    onInitRepo,
    onSelectCommit,
    formatTime,
}) => (
    <div className="w-80 flex flex-col bg-sidebar border-0 shadow-panel shrink-0 overflow-hidden">
        <div className="p-4 bg-card border-0 shrink-0">
            <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-xl text-primary-bright shrink-0">account_tree</span>
                    <div>
                        <h2 className="font-bold text-sm text-text-primary tracking-tight leading-none">Source Control</h2>
                        <span className="text-[10px] text-accent-emerald font-sans flex items-center gap-1 mt-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-accent-emerald animate-pulse" />
                            Git Active
                        </span>
                    </div>
                </div>
                {loading && <span className="material-symbols-outlined text-sm animate-spin text-primary-bright">sync</span>}
            </div>
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-4">
            <div className="flex p-1 bg-card rounded-xl border-0 shadow-card shrink-0">
                <button
                    onClick={() => setActiveTab('commits')}
                    className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-0 cursor-pointer ${
                        activeTab === 'commits' ? 'bg-primary text-on-primary shadow-card' : 'text-text-tertiary hover:text-text-primary bg-transparent'
                    }`}
                >
                    <span className="material-symbols-outlined text-sm">commit</span>
                    Commits
                </button>
                <button
                    onClick={() => setActiveTab('builds')}
                    className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-0 cursor-pointer ${
                        activeTab === 'builds' ? 'bg-primary text-on-primary shadow-card' : 'text-text-tertiary hover:text-text-primary bg-transparent'
                    }`}
                >
                    <span className="material-symbols-outlined text-sm">history</span>
                    Builds
                </button>
            </div>

            {activeTab === 'commits' && (
                <div className="space-y-4">
                    {isGitRepo && (
                        <div className="p-3 rounded-xl bg-card border-0 shadow-card space-y-2.5">
                            <textarea
                                value={commitMessage}
                                onChange={(e) => setCommitMessage(e.target.value)}
                                placeholder="Commit message"
                                className="w-full bg-input border-0 rounded-lg p-2.5 text-xs text-text-primary placeholder:text-text-tertiary shadow-input focus:outline-none focus:ring-1 focus:ring-primary resize-none h-20 custom-scrollbar"
                            />
                            <div className="flex gap-2">
                                <button
                                    onClick={onCommit}
                                    disabled={!commitMessage.trim() || isCommitting || changedFilesCount === 0}
                                    className="flex-1 py-1.5 bg-primary text-on-primary rounded-lg text-[10px] font-bold uppercase tracking-wider hover:bg-primary-hover transition-all disabled:opacity-30 flex items-center justify-center gap-1.5 border-0 shadow-card cursor-pointer"
                                >
                                    <span className="material-symbols-outlined text-sm">check_circle</span>
                                    Commit
                                </button>
                                <InlineTooltip label="Stash Changes" side="top">
                                    <button
                                        onClick={onStash}
                                        disabled={isCommitting || changedFilesCount === 0}
                                        className="p-1.5 bg-elevated hover:bg-elevated-hover text-icon-secondary hover:text-text-primary rounded-lg border-0 shadow-card transition-all cursor-pointer disabled:opacity-30"
                                    >
                                        <span className="material-symbols-outlined text-sm">archive</span>
                                    </button>
                                </InlineTooltip>
                                <InlineTooltip label="Pop Stash" side="top">
                                    <button
                                        onClick={onStashPop}
                                        disabled={isCommitting}
                                        className="p-1.5 bg-elevated hover:bg-elevated-hover text-icon-secondary hover:text-text-primary rounded-lg border-0 shadow-card transition-all cursor-pointer disabled:opacity-30"
                                    >
                                        <span className="material-symbols-outlined text-sm">unarchive</span>
                                    </button>
                                </InlineTooltip>
                            </div>
                            {changedFilesCount > 0 && (
                                <div className="flex items-center gap-2 pt-2 text-[9px] font-bold uppercase tracking-widest text-accent-amber">
                                    <span className="w-1.5 h-1.5 rounded-full bg-accent-amber animate-pulse" />
                                    {changedFilesCount} Pending Change(s)
                                </div>
                            )}
                        </div>
                    )}

                    <div className="space-y-1">
                        <div className="px-2 text-[10px] font-bold text-text-tertiary uppercase tracking-wider mb-2">History</div>
                        {isGitRepo === false ? (
                            <div className="p-6 text-center bg-card rounded-xl border-0 shadow-card">
                                <span className="material-symbols-outlined text-3xl text-accent-amber mb-2">warning</span>
                                <div className="text-xs font-bold text-text-primary mb-2">No Repository</div>
                                <button
                                    onClick={onInitRepo}
                                    className="w-full py-1.5 bg-primary text-on-primary rounded-lg text-[10px] font-bold uppercase border-0 cursor-pointer hover:bg-primary-hover"
                                >
                                    Initialize Git
                                </button>
                            </div>
                        ) : commits.length === 0 ? (
                            <div className="p-6 text-center text-text-tertiary">
                                <span className="material-symbols-outlined text-2xl opacity-30 mb-1">history</span>
                                <div className="text-[10px] font-bold uppercase">No Commits</div>
                            </div>
                        ) : (
                            commits.map((commit, idx) => {
                                const cleanMsg = commit.message
                                    ? commit.message.split('\n')[0].replace(/<<BLOCK:[^>]+>>/g, '').trim() || 'Commit'
                                    : 'Commit';

                                return (
                                    <button
                                        key={commit.hash}
                                        onClick={() => onSelectCommit(commit)}
                                        className={`w-full text-left p-2.5 rounded-xl transition-all duration-150 group cursor-pointer mb-1 border-0 ${
                                            selectedCommit?.hash === commit.hash
                                                ? 'bg-elevated text-text-primary shadow-card'
                                                : 'bg-card hover:bg-elevated text-text-secondary hover:text-text-primary'
                                        }`}
                                    >
                                        <div className="flex items-start gap-2.5">
                                            <div className={`mt-1 h-2.5 w-2.5 rounded-full shrink-0 ${idx === 0 ? 'bg-primary' : 'bg-border'}`} />
                                            <div className="min-w-0 flex-1">
                                                <div className="text-xs font-semibold text-text-primary truncate mb-0.5">{cleanMsg}</div>
                                                <div className="flex items-center gap-2 text-[9px] font-medium text-text-tertiary uppercase tracking-wider">
                                                    <span className="font-sans text-primary-bright font-bold">{commit.hash.substring(0, 7)}</span>
                                                    <span>•</span>
                                                    <span>{formatTime(commit.timestamp)}</span>
                                                </div>
                                            </div>
                                        </div>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'builds' && (
                <div className="space-y-4">
                    <div className="px-3 text-[10px] font-black text-text-tertiary uppercase tracking-[0.2em] mb-1">Compilation Log</div>
                    <React.Suspense fallback={<div className="flex items-center justify-center p-8"><span className="material-symbols-outlined animate-spin opacity-20">sync</span></div>}>
                        <CompilationHistory onUpload={() => {}} connectedPort={connectedPort} />
                    </React.Suspense>
                </div>
            )}
        </div>
    </div>
);
