import React from 'react';
import type { GitCommit } from './SourceControlCommitSidebar';

export interface GitDiffFileStats {
    path: string;
    insertions: number;
    deletions: number;
    status: string;
}

interface SourceControlDiffViewerProps {
    selectedCommit: GitCommit | null;
    commitFiles: GitDiffFileStats[];
    selectedCommitFile: string | null;
    diffMode: 'commit' | 'current';
    diffLoading: boolean;
    diffContent: string;
    onRestore: () => void;
    onToggleDiffMode: () => void;
    onSelectFile: (filePath: string) => void;
    formatTime: (timestamp: number) => string;
}

const renderDiff = (diff: string) => {
    if (!diff) return null;
    return diff
        .split('\n')
        .filter((line) => (
            !line.startsWith('diff --git') &&
            !line.startsWith('index ') &&
            !line.startsWith('--- a/') &&
            !line.startsWith('+++ b/')
        ))
        .map((line, i) => {
            let className = 'text-text-secondary';
            if (line.startsWith('+')) className = 'text-accent-emerald bg-status-success-bg';
            else if (line.startsWith('-')) className = 'text-accent-rose bg-status-error-bg';
            else if (line.startsWith('@@')) className = 'text-primary-bright bg-primary-soft';
            return (
                <div key={i} className={`${className} px-2 py-0.5 font-sans text-xs whitespace-pre`}>
                    {line}
                </div>
            );
        });
};

export const SourceControlDiffViewer: React.FC<SourceControlDiffViewerProps> = ({
    selectedCommit,
    commitFiles,
    selectedCommitFile,
    diffMode,
    diffLoading,
    diffContent,
    onRestore,
    onToggleDiffMode,
    onSelectFile,
    formatTime,
}) => (
    <div className="flex-1 flex flex-col bg-app overflow-hidden">
        {!selectedCommit ? (
            <div className="flex-1 flex flex-col items-center justify-center relative overflow-hidden p-12">
                <div className="relative text-center max-w-sm">
                    <div className="w-16 h-16 flex items-center justify-center mx-auto mb-4">
                        <span className="material-symbols-outlined text-4xl text-icon-muted">difference</span>
                    </div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-text-secondary">Diff Inspector</h3>
                </div>
            </div>
        ) : (
            <>
                <div className="p-5 bg-card border-0 shrink-0 shadow-panel">
                    <div className="flex items-start justify-between gap-6">
                        <div className="min-w-0 space-y-2">
                            <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 rounded bg-elevated text-text-secondary text-[9px] font-bold tracking-wider uppercase border-0">Commit Detail</span>
                                <span className="text-[10px] font-sans text-text-tertiary" title={selectedCommit.hash}>{selectedCommit.hash.substring(0, 10)}</span>
                            </div>
                            <h1 className="text-sm font-bold text-text-primary leading-tight pr-4">{selectedCommit.message}</h1>
                            <div className="flex items-center gap-4 text-[10px] text-text-tertiary uppercase tracking-wider font-semibold">
                                <div className="flex items-center gap-1.5">
                                    <span className="material-symbols-outlined text-sm">person_outline</span>
                                    {selectedCommit.author?.split(' <')[0]}
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <span className="material-symbols-outlined text-sm">schedule</span>
                                    {formatTime(selectedCommit.timestamp)}
                                </div>
                                {selectedCommit.stats && (
                                    <div className="flex items-center gap-1.5 text-primary-bright">
                                        <span className="material-symbols-outlined text-sm">edit_note</span>
                                        {selectedCommit.stats.files_changed} Files
                                    </div>
                                )}
                            </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                onClick={onRestore}
                                className="h-8 px-3 bg-elevated hover:bg-status-error-bg hover:text-accent-rose text-text-primary rounded-lg text-[10px] font-semibold tracking-wider transition-all flex items-center gap-2 cursor-pointer border-0 shadow-card"
                            >
                                <span className="material-symbols-outlined text-sm">restore</span>
                                Restore
                            </button>
                            <button
                                onClick={onToggleDiffMode}
                                className="h-8 px-3 bg-elevated hover:bg-elevated-hover text-text-primary rounded-lg text-[10px] font-semibold tracking-wider transition-all flex items-center gap-2 cursor-pointer border-0 shadow-card"
                            >
                                <span className="material-symbols-outlined text-sm">{diffMode === 'commit' ? 'visibility' : 'compare_arrows'}</span>
                                {diffMode === 'commit' ? 'Commit' : 'Live'}
                            </button>
                        </div>
                    </div>

                    <div className="mt-4">
                        <div className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider mb-2">Changed Files</div>
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2">
                            {commitFiles.map((file) => (
                                <button
                                    key={file.path}
                                    onClick={() => onSelectFile(file.path)}
                                    className={`flex flex-col gap-1 px-3 py-2 rounded-xl border-0 transition-all duration-150 text-left cursor-pointer ${
                                        selectedCommitFile === file.path
                                            ? 'bg-elevated text-text-primary shadow-card'
                                            : 'bg-panel hover:bg-elevated text-text-secondary hover:text-text-primary'
                                    }`}
                                >
                                    <div className="flex items-center gap-2">
                                        <span className={`text-[10px] font-bold ${file.status === 'M' ? 'text-accent-amber' : file.status === 'A' ? 'text-accent-emerald' : 'text-accent-rose'}`}>
                                            {file.status}
                                        </span>
                                        <span className="text-[11px] font-medium truncate">{file.path.split('/').pop() || file.path}</span>
                                    </div>
                                    <div className="flex items-center gap-2 text-[9px] font-bold text-text-tertiary tabular-nums">
                                        <span className="text-accent-emerald">+{file.insertions}</span>
                                        <span className="text-accent-rose">-{file.deletions}</span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                <div className="flex-1 overflow-auto bg-app p-6 relative">
                    <div className="relative z-10 max-w-5xl mx-auto rounded-2xl border-0 bg-panel overflow-hidden shadow-panel-floating">
                        {diffLoading ? (
                            <div className="flex flex-col items-center justify-center p-20 text-text-tertiary">
                                <span className="material-symbols-outlined text-4xl animate-spin mb-4 text-primary-bright">sync</span>
                                <div className="text-[10px] font-bold uppercase tracking-widest">Analyzing Diff...</div>
                            </div>
                        ) : diffContent ? (
                            <div className="p-4 overflow-x-auto custom-scrollbar">{renderDiff(diffContent)}</div>
                        ) : (
                            <div className="p-20 text-center text-text-tertiary">
                                <span className="material-symbols-outlined text-3xl opacity-30 mb-2">find_in_page</span>
                                <div className="text-[10px] font-bold uppercase tracking-widest">No Diff Available</div>
                            </div>
                        )}
                    </div>
                </div>
            </>
        )}
    </div>
);
