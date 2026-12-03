import React, { useState } from 'react';
import { TurnModifiedFile } from './ChatNodeTypes';
import { TurnDiffBlock } from './TurnDiffBlock';
import { resolveFriendlyBoardName } from './ChatHardwareHelpers';
import { FileIcon } from '../../../utils/fileIcons';
import { MiniRing } from '../../Tools/CompilationReport';
import { setLatestReviewData } from '../../../store/reviewChangesStore';

export interface ChatTurnModifiedFilesProps {
    modifiedFiles: TurnModifiedFile[];
    totalAdded: number;
    totalRemoved: number;
    hardwareSummary?: {
        success: boolean;
        type: string;
        board: string;
        port?: any;
        duration: any;
        log?: any;
        flash?: any;
        ram?: any;
    } | null;
    commitId?: string;
}

export const ChatTurnModifiedFiles: React.FC<ChatTurnModifiedFilesProps> = React.memo(({
    modifiedFiles,
    totalAdded,
    totalRemoved,
    hardwareSummary,
    commitId,
}) => {
    const [isFileListExpanded, setIsFileListExpanded] = useState(false);
    const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});

    const cleanPath = (path: string) => {
        return path.replace(/^c:[/\\]work[/\\]arc-ide[/\\]/i, '')
                   .replace(/^c:[/\\]work[/\\]/i, '')
                   .replace(/[/\\]/g, '/');
    };

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            const scrollContainer = e.currentTarget.closest('.chat-scroll-container, .overflow-y-auto') as HTMLElement | null;
            if (scrollContainer) {
                scrollContainer.scrollTop += e.deltaY;
            }
        }
    };

    const handleReview = () => {
        setLatestReviewData({ turnFiles: modifiedFiles, commitId });
        window.dispatchEvent(new CustomEvent('app-action-open_file', {
            detail: { 
                path: 'git-diff:all', 
                commitId: commitId,
                turnFiles: modifiedFiles 
            }
        }));
    };

    const isValidHwSummary = Boolean(hardwareSummary && (
        (!hardwareSummary.success && Boolean(hardwareSummary.log)) ||
        (hardwareSummary.success && hardwareSummary.type === 'upload') ||
        (hardwareSummary.success && hardwareSummary.type === 'build' && Boolean(hardwareSummary.flash && hardwareSummary.ram))
    ));

    if (modifiedFiles.length === 0 && !isValidHwSummary) return null;

    return (
        <div className="mt-4 space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-300">
            {/* 1. Files Changed Pill / Expandable Card */}
            {modifiedFiles.length > 0 && (
                <div onWheel={handleWheel} className="bg-card rounded-xl shadow-card border-none p-2.5 transition-all">
                    {/* Header Row */}
                    <div className="flex items-center justify-between select-none">
                        {/* Clickable Left: "X files changed +A -B" */}
                        <div 
                            onClick={() => setIsFileListExpanded(prev => !prev)}
                            className="flex items-center gap-2 cursor-pointer group py-0.5 px-1 rounded-lg hover:bg-bg-hover transition-colors"
                        >
                            <span className="text-[12px] font-medium text-text-primary tracking-tight">
                                {modifiedFiles.length} file{modifiedFiles.length === 1 ? '' : 's'} changed
                            </span>
                            <div className="flex items-center gap-1.5 text-[11px] font-sans font-semibold">
                                {totalAdded > 0 && <span className="text-accent-emerald">+{totalAdded}</span>}
                                {totalRemoved > 0 && <span className="text-accent-rose">-{totalRemoved}</span>}
                                {totalAdded === 0 && totalRemoved === 0 && <span className="text-text-tertiary">±0</span>}
                            </div>
                        </div>
                        
                        {/* Right: Review Button + Collapse/Expand Button */}
                        <div className="flex items-center gap-1.5">
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    handleReview();
                                }}
                                className="inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-text-primary bg-elevated hover:bg-elevated-hover px-2.5 py-1 rounded-lg transition-all border-none cursor-pointer shadow-card leading-none"
                            >
                                <span className="material-symbols-outlined text-[13px] opacity-80 leading-none flex items-center justify-center shrink-0">rate_review</span>
                                <span className="leading-none flex items-center shrink-0">Review</span>
                            </button>
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setIsFileListExpanded(prev => !prev);
                                }}
                                className="inline-flex items-center justify-center w-6 h-6 rounded-lg text-icon-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover transition-all border-none cursor-pointer shadow-card"
                                title={isFileListExpanded ? 'Collapse files' : 'Expand files'}
                            >
                                <span className="material-symbols-outlined text-[15px] leading-none">
                                    {isFileListExpanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                                </span>
                            </button>
                        </div>
                    </div>

                    {/* File List — Only shown when isFileListExpanded is true */}
                    {isFileListExpanded && (
                        <div className="space-y-1.5 mt-2.5 pt-2 border-t border-border-dim animate-in fade-in slide-in-from-top-1 duration-200">
                            {modifiedFiles.map((f) => {
                                const isFileExpanded = expandedFiles[f.fullPath] !== undefined ? expandedFiles[f.fullPath] : false;
                                const hasEdits = (f.rawDiff && f.rawDiff.trim().length > 0) || (f.hunks && f.hunks.length > 0);

                                return (
                                    <div key={f.fullPath} className="rounded-lg bg-panel p-2 border-none">
                                        {/* File Header Row */}
                                        <div
                                            onClick={() => {
                                                setExpandedFiles(prev => ({
                                                    ...prev,
                                                    [f.fullPath]: !isFileExpanded
                                                }));
                                            }}
                                            className="flex items-center justify-between cursor-pointer group"
                                        >
                                            <div className="flex items-center gap-2 max-w-[75%] min-w-0">
                                                <FileIcon filename={f.basename} className="w-3.5 h-3.5 flex-shrink-0" />
                                                <span 
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        window.dispatchEvent(new CustomEvent('app-action-open_file', {
                                                            detail: { path: f.fullPath }
                                                        }));
                                                    }}
                                                    className="text-[11px] font-medium tracking-wide truncate text-text-secondary group-hover:text-text-primary hover:underline"
                                                    title={cleanPath(f.fullPath)}
                                                >
                                                    {cleanPath(f.fullPath)}
                                                </span>
                                                {f.status === 'A' && (
                                                    <span className="px-1 py-0.2 rounded text-[8.5px] font-sans font-bold bg-status-success-bg text-accent-emerald border-none">
                                                        A
                                                    </span>
                                                )}
                                                {f.status === 'D' && (
                                                    <span className="px-1 py-0.2 rounded text-[8.5px] font-sans font-bold bg-status-error-bg text-accent-rose border-none">
                                                        D
                                                    </span>
                                                )}
                                            </div>
                                            
                                            <div className="flex items-center gap-2 shrink-0">
                                                {(f.added > 0 || f.removed > 0) && (
                                                    <div className="flex items-center gap-1.5 text-[10px] font-sans font-bold">
                                                        {f.added > 0 && <span className="text-accent-emerald">+{f.added}</span>}
                                                        {f.removed > 0 && <span className="text-accent-rose">-{f.removed}</span>}
                                                    </div>
                                                )}
                                                {hasEdits && (
                                                    <span className="material-symbols-outlined text-[14px] text-icon-muted group-hover:text-icon-main transition-colors">
                                                        {isFileExpanded ? 'expand_less' : 'expand_more'}
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {/* Code Edits (Inline Diff) */}
                                        {isFileExpanded && hasEdits && (
                                            <TurnDiffBlock diff={f.rawDiff} hunks={f.hunks} />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* 2. Hardware Summary Section */}
            {isValidHwSummary && hardwareSummary && (
                <div className="bg-card rounded-xl p-3 flex items-center gap-3.5 group/hw border-none shadow-card">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border-none ${
                        hardwareSummary.success 
                            ? 'bg-status-success-bg text-accent-emerald'
                            : 'bg-status-error-bg text-accent-rose'
                    }`}>
                        <span className={`material-symbols-outlined text-[18px] ${!hardwareSummary.success ? 'animate-pulse' : ''}`}>
                            {hardwareSummary.success ? (hardwareSummary.type === 'upload' ? 'bolt' : 'verified') : 'error'}
                        </span>
                    </div>
                    
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="text-[11px] font-semibold text-text-primary">
                                {hardwareSummary.type === 'upload' 
                                    ? (hardwareSummary.success ? 'Firmware Deployed' : 'Upload Failed') 
                                    : (hardwareSummary.success ? 'Build Successful' : 'Build Failed')}
                            </span>
                            <div className="h-2.5 w-px bg-border-dim" />
                            <span className="text-[10px] text-text-secondary truncate font-sans font-medium">{resolveFriendlyBoardName(hardwareSummary.board)}</span>
                        </div>
                        <div className="mt-0.5 text-[9px] text-text-tertiary flex items-center gap-2">
                            <span className="material-symbols-outlined text-[10px]">schedule</span>
                            {hardwareSummary.duration > 0 ? (hardwareSummary.duration >= 1000 ? (hardwareSummary.duration / 1000).toFixed(1) + 's' : hardwareSummary.duration + 'ms') : '---'}
                            {hardwareSummary.port && (
                                <>
                                    <div className="w-1 h-1 rounded-full bg-border" />
                                    <span className="material-symbols-outlined text-[10px]">settings_input_component</span>
                                    {hardwareSummary.port}
                                </>
                            )}
                        </div>
                        {!hardwareSummary.success && hardwareSummary.log && (
                            <div className="mt-2 text-[10px] text-accent-rose font-sans line-clamp-2 bg-status-error-bg p-2 rounded-lg border-none">
                                {hardwareSummary.log}
                            </div>
                        )}
                    </div>

                    {hardwareSummary.success && hardwareSummary.flash && hardwareSummary.ram && (
                        <div className="flex items-center gap-4 shrink-0 pr-1">
                            {hardwareSummary.flash.total > 0 && (
                                <div className="flex flex-col items-center gap-0.5" title={`Flash: ${hardwareSummary.flash.used} / ${hardwareSummary.flash.total} bytes (${Math.round((hardwareSummary.flash.used / hardwareSummary.flash.total) * 100)}%)`}>
                                    <MiniRing 
                                        percentage={Math.min((hardwareSummary.flash.used / hardwareSummary.flash.total) * 100, 100)} 
                                        color={(() => {
                                            const p = (hardwareSummary.flash.used / hardwareSummary.flash.total) * 100;
                                            if (p < 70) return 'var(--accent-green)';
                                            if (p < 90) return 'var(--accent-amber)';
                                            return 'var(--accent-rose)';
                                        })()} 
                                        size={28}
                                    />
                                    <span className="text-[9px] font-sans font-semibold text-text-secondary">
                                        {Math.round((hardwareSummary.flash.used / hardwareSummary.flash.total) * 100)}%
                                    </span>
                                    <span className="text-[8px] text-text-tertiary uppercase font-bold tracking-tighter">Flash</span>
                                </div>
                            )}
                            {hardwareSummary.ram.total > 0 && (
                                <div className="flex flex-col items-center gap-0.5" title={`RAM: ${hardwareSummary.ram.used} / ${hardwareSummary.ram.total} bytes (${Math.round((hardwareSummary.ram.used / hardwareSummary.ram.total) * 100)}%)`}>
                                    <MiniRing 
                                        percentage={Math.min((hardwareSummary.ram.used / hardwareSummary.ram.total) * 100, 100)} 
                                        color={(() => {
                                            const p = (hardwareSummary.ram.used / hardwareSummary.ram.total) * 100;
                                            if (p < 70) return 'var(--accent-green)';
                                            if (p < 90) return 'var(--accent-amber)';
                                            return 'var(--accent-rose)';
                                        })()} 
                                        size={28}
                                    />
                                    <span className="text-[9px] font-sans font-semibold text-text-secondary">
                                        {Math.round((hardwareSummary.ram.used / hardwareSummary.ram.total) * 100)}%
                                    </span>
                                    <span className="text-[8px] text-text-tertiary uppercase font-bold tracking-tighter">RAM</span>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});
