import React, { useState, useRef, useEffect } from 'react';
import { useLogs } from '../../store/LogStore';
import { copyToClipboard } from '../../utils/clipboard';
import { invoke } from '@tauri-apps/api/core';
import { parseAnsi } from '../../utils/ansiParser';
import { formatBytes } from '../../utils/compileOutputParser';
import { InlineTooltip } from '../Common/InlineTooltip';

export interface CompileStats {
    flash: { used: number; max: number };
    ram: { used: number; max: number };
    duration: number;
    success: boolean;
    isEstimated?: boolean;
}

export interface CompilerOutputViewProps {
    isCompiling?: boolean;
    compileStats?: CompileStats | null;
    elapsedTime?: number;
    onCancelCompile?: () => void;
    exportPath?: string;
    onNavigateToError?: (msg: string) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    onMouseUp?: () => void;
}

export const CompilerOutputView: React.FC<CompilerOutputViewProps> = ({
    isCompiling = false,
    compileStats = null,
    elapsedTime = 0,
    onCancelCompile,
    exportPath = '',
    onNavigateToError,
    onContextMenu,
    onMouseUp,
}) => {
    const terminalLogs = useLogs('terminal');
    const [isCopied, setIsCopied] = useState(false);
    const logsContainerRef = useRef<HTMLDivElement>(null);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) {
                clearTimeout(copyTimerRef.current);
                copyTimerRef.current = null;
            }
        };
    }, []);

    // High-performance direct auto-scroll without smooth-scroll animation collisions
    // (depends on terminalLogs reference so auto-scroll keeps working after LogStore hits MAX_LOGS)
    useEffect(() => {
        if (logsContainerRef.current) {
            const container = logsContainerRef.current;
            const rafId = requestAnimationFrame(() => {
                container.scrollTop = container.scrollHeight;
            });
            return () => cancelAnimationFrame(rafId);
        }
    }, [terminalLogs]);

    const handleCopyAll = async () => {
        const text = terminalLogs.map(l => l.message).join('\n');
        await copyToClipboard(text);
        setIsCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            setIsCopied(false);
        }, 2000);
    };

    const handleSendToAI = () => {
        const text = terminalLogs.map(l => l.message).join('\n');
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'terminal-output',
                content: text,
                label: 'Build Output'
            }
        }));
    };

    return (
        <div className="h-full flex flex-col bg-app">
            {/* Header with quick action buttons */}
            <div className="flex items-center justify-between px-4 py-2 bg-panel border-b border-white/[0.06] shrink-0 select-none">
                <span className="text-xs text-text-secondary font-medium font-sans flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-sm text-primary">terminal</span>
                    Compilation Output
                </span>
                <div className="flex items-center gap-2">
                    <button
                        onClick={handleCopyAll}
                        className={`flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-lg transition-colors border ${
                            isCopied
                                ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
                                : 'text-text-secondary hover:text-text-primary hover:bg-white/5 border-white/10'
                        }`}
                        data-tooltip="Copy Output"
                    >
                        <span className="material-symbols-outlined text-xs">
                            {isCopied ? 'check' : 'content_copy'}
                        </span>
                        {isCopied ? 'Copied' : 'Copy'}
                    </button>

                    <button
                        onClick={handleSendToAI}
                        className="flex items-center gap-1 px-2.5 py-1 text-[11px] text-text-secondary hover:text-primary hover:bg-primary/10 rounded-lg transition-colors border border-white/10"
                        data-tooltip="Send Build Output to Arc AI"
                    >
                        <span className="material-symbols-outlined text-xs">auto_awesome</span>
                        AI
                    </button>

                    {isCompiling && onCancelCompile && (
                        <button
                            onClick={onCancelCompile}
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors border border-red-500/20"
                            data-tooltip="Cancel Compilation"
                        >
                            <span className="material-symbols-outlined text-xs">stop_circle</span>
                            Cancel
                        </button>
                    )}
                </div>
            </div>

            {/* Scrollable logs body */}
            <div
                ref={logsContainerRef}
                className="flex-1 p-4 font-sans text-xs text-text-secondary overflow-y-auto custom-scrollbar select-text cursor-text"
                onContextMenu={onContextMenu}
                onMouseUp={onMouseUp}
            >
                {/* Active compilation timer */}
                {isCompiling && (
                    <div className="flex items-center gap-2 mb-3 pb-2 border-b border-border-dim">
                        <span className="material-symbols-outlined text-primary text-lg animate-spin">progress_activity</span>
                        <span className="text-text-primary font-medium">Compiling sketch...</span>
                        <span className="text-primary font-bold text-xs bg-primary/10 px-2 py-0.5 rounded font-sans">{elapsedTime}s</span>
                    </div>
                )}

                {/* Compilation Stats metrics bar */}
                {!isCompiling && compileStats && (
                    <div className="flex items-center gap-4 mb-3 pb-3 border-b border-border-dim flex-wrap">
                        {/* Success / Fail indicator */}
                        <div className={`flex items-center gap-1.5 ${compileStats.success ? 'text-emerald-400' : 'text-rose-400'}`}>
                            <span className="material-symbols-outlined text-base">
                                {compileStats.success ? 'check_circle' : 'error'}
                            </span>
                            <span className="font-semibold text-xs">
                                {compileStats.success ? 'Build Success' : 'Build Failed'}
                            </span>
                        </div>

                        {/* Flash usage progress */}
                        {(() => {
                            const flashMax = compileStats.flash.max > 0 ? compileStats.flash.max : 1;
                            const flashPercent = Math.min(Math.round((compileStats.flash.used / flashMax) * 100), 100);
                            return (
                                <InlineTooltip label={`Flash: ${formatBytes(compileStats.flash.used)} / ${formatBytes(compileStats.flash.max)} (${flashPercent}%)`} side="bottom">
                                    <div className="flex items-center gap-2 cursor-default">
                                        <span className="text-text-tertiary text-[10px] uppercase font-sans">Flash:</span>
                                        <div className="w-20 h-1.5 bg-white/10 rounded-full overflow-hidden">
                                            <div
                                                className="h-full rounded-full transition-all"
                                                style={{
                                                    width: `${flashPercent}%`,
                                                    backgroundColor: flashPercent < 70 ? '#22c55e' : flashPercent < 90 ? '#eab308' : '#ef4444'
                                                }}
                                            />
                                        </div>
                                        <span className="text-[10px] text-text-secondary font-sans">{flashPercent}%</span>
                                        <span className="text-[9px] text-text-tertiary font-sans">({formatBytes(compileStats.flash.used)})</span>
                                    </div>
                                </InlineTooltip>
                            );
                        })()}

                        {/* RAM usage progress */}
                        {(() => {
                            const ramMax = compileStats.ram.max > 0 ? compileStats.ram.max : 1;
                            const ramPercent = Math.min(Math.round((compileStats.ram.used / ramMax) * 100), 100);
                            return (
                                <InlineTooltip label={`RAM: ${formatBytes(compileStats.ram.used)} / ${formatBytes(compileStats.ram.max)} (${ramPercent}%)`} side="bottom">
                                    <div className="flex items-center gap-2 cursor-default">
                                        <span className="text-text-tertiary text-[10px] uppercase font-sans">RAM:</span>
                                        <div className="w-20 h-1.5 bg-white/10 rounded-full overflow-hidden">
                                            <div
                                                className="h-full rounded-full transition-all"
                                                style={{
                                                    width: `${ramPercent}%`,
                                                    backgroundColor: ramPercent < 70 ? '#22c55e' : ramPercent < 90 ? '#eab308' : '#ef4444'
                                                }}
                                            />
                                        </div>
                                        <span className="text-[10px] text-text-secondary font-sans">{ramPercent}%</span>
                                        <span className="text-[9px] text-text-tertiary font-sans">({formatBytes(compileStats.ram.used)})</span>
                                    </div>
                                </InlineTooltip>
                            );
                        })()}

                        {/* Estimated / Live Badge */}
                        <div className={`text-[8px] px-1.5 py-0.5 rounded border ${compileStats.isEstimated ? 'bg-amber-400/5 text-amber-400/80 border-amber-400/20' : 'bg-emerald-400/5 text-emerald-400/80 border-emerald-400/20'} uppercase font-bold tracking-wider`}>
                            {compileStats.isEstimated ? 'Estimated' : 'Live'}
                        </div>

                        {/* Duration */}
                        <span className="text-text-tertiary text-[10px] font-sans">
                            {(compileStats.duration / 1000).toFixed(1)}s
                        </span>

                        {/* Export path launcher */}
                        {exportPath && (
                            <button
                                onClick={async () => {
                                    await invoke('execute_shell_command', { command: `explorer "${exportPath}"` });
                                }}
                                className="flex items-center gap-1 px-2 py-0.5 text-[10px] text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10 rounded transition-colors"
                            >
                                <span className="material-symbols-outlined text-xs">folder_open</span>
                                Open Export
                            </button>
                        )}
                    </div>
                )}

                {/* Log entries */}
                {terminalLogs.length === 0 ? (
                    <div className="text-text-tertiary italic text-center py-6 opacity-60">No compilation logs yet...</div>
                ) : (
                    terminalLogs.map((log, i) => {
                        const { text, color } = parseAnsi(log.message);
                        const isError = log.message.toLowerCase().includes('error:') || log.message.toLowerCase().includes('failed:');
                        return (
                            <div
                                key={i}
                                className={`${color} py-0.5 hover:bg-white/[0.04] rounded px-1.5 transition-colors group relative cursor-pointer font-sans leading-relaxed`}
                                onClick={() => onNavigateToError && onNavigateToError(log.message)}
                            >
                                {isError && (
                                    <div className="absolute left-0 top-0 bottom-0 w-0.5 bg-rose-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                                )}
                                <span className="opacity-30 mr-3 select-none inline-block w-7 text-right font-sans">{i + 1}</span>
                                <span className="whitespace-pre-wrap">{text}</span>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
};
