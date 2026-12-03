import React, { useState } from 'react';
import { AgentStep } from '../../../types';
import { parseHardwareStep, resolveFriendlyBoardName } from '../node/ChatHardwareHelpers';
import { MiniRing } from '../../Tools/CompilationReport';

export interface HardwareBuildCardProps {
    step: AgentStep;
    isStreaming?: boolean;
}

export const HardwareBuildCard: React.FC<HardwareBuildCardProps> = ({ step, isStreaming }) => {
    const [isDetailsExpanded, setIsDetailsExpanded] = useState(false);
    const [copied, setCopied] = useState(false);

    const hw = parseHardwareStep(step);
    if (!hw) return null;

    const isRunning = isStreaming && step.status === 'running' && !step.details?.result;
    const isSuccess = !isRunning && hw.success;
    const isFailed = !isRunning && !hw.success;
    const isUpload = hw.type === 'upload';

    const handleCopyLog = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (hw.log) {
            navigator.clipboard.writeText(hw.log);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        }
    };

    return (
        <div className="my-2.5 w-full bg-card rounded-xl p-3.5 shadow-md shadow-black/40 border-none select-none transition-all">
            <div className="flex items-center gap-3.5">
                {/* Status Icon */}
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border-none ${
                    isRunning
                        ? 'bg-elevated text-sky-400'
                        : isSuccess
                            ? 'bg-status-success-bg text-accent-emerald'
                            : 'bg-status-error-bg text-accent-rose'
                }`}>
                    <span className={`material-symbols-outlined text-[18px] ${isRunning ? 'animate-spin' : ''}`}>
                        {isRunning
                            ? 'progress_activity'
                            : isSuccess
                                ? (isUpload ? 'bolt' : 'verified')
                                : 'error'}
                    </span>
                </div>

                {/* Primary Labels & Metadata */}
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-[12px] font-semibold text-text-primary tracking-tight">
                            {isRunning
                                ? (isUpload ? 'Deploying Firmware...' : 'Compiling Sketch...')
                                : isSuccess
                                    ? (isUpload ? 'Firmware Deployed' : 'Build Successful')
                                    : (isUpload ? 'Upload Failed' : 'Build Failed')}
                        </span>
                        {hw.board && (
                            <>
                                <div className="h-2.5 w-px bg-white/10 shrink-0" />
                                <span className="text-[11px] text-text-secondary font-medium truncate">
                                    {resolveFriendlyBoardName(hw.board)}
                                </span>
                            </>
                        )}
                    </div>

                    <div className="mt-1 text-[10px] text-slate-400 flex items-center gap-2">
                        {hw.duration > 0 && (
                            <span className="flex items-center gap-1 font-mono">
                                <span className="material-symbols-outlined text-[12px]">schedule</span>
                                {hw.duration >= 1000 ? `${(hw.duration / 1000).toFixed(1)}s` : `${hw.duration}ms`}
                            </span>
                        )}
                        {hw.port && (
                            <>
                                <div className="w-1 h-1 rounded-full bg-white/20 shrink-0" />
                                <span className="flex items-center gap-1 font-mono">
                                    <span className="material-symbols-outlined text-[12px]">settings_input_component</span>
                                    {hw.port}
                                </span>
                            </>
                        )}
                    </div>
                </div>

                {/* Right Action: Memory MiniRings (on Success) or Details Button (on Failure) */}
                {isSuccess && hw.flash && hw.ram && (
                    <div className="flex items-center gap-4 shrink-0 pr-1">
                        {hw.flash.total > 0 && (
                            <div className="flex flex-col items-center gap-0.5" title={`Flash: ${hw.flash.used} / ${hw.flash.total} bytes`}>
                                <MiniRing 
                                    percentage={Math.min((hw.flash.used / hw.flash.total) * 100, 100)} 
                                    color={(() => {
                                        const p = (hw.flash.used / hw.flash.total) * 100;
                                        if (p < 70) return '#22c55e';
                                        if (p < 90) return '#eab308';
                                        return '#ef4444';
                                    })()} 
                                    size={28}
                                />
                                <span className="text-[9px] font-sans font-semibold text-text-secondary">
                                    {Math.round((hw.flash.used / hw.flash.total) * 100)}%
                                </span>
                                <span className="text-[8px] font-sans font-bold text-slate-400 tracking-wider">FLASH</span>
                            </div>
                        )}
                        {hw.ram.total > 0 && (
                            <div className="flex flex-col items-center gap-0.5" title={`RAM: ${hw.ram.used} / ${hw.ram.total} bytes`}>
                                <MiniRing 
                                    percentage={Math.min((hw.ram.used / hw.ram.total) * 100, 100)} 
                                    color={(() => {
                                        const p = (hw.ram.used / hw.ram.total) * 100;
                                        if (p < 70) return '#22c55e';
                                        if (p < 90) return '#eab308';
                                        return '#ef4444';
                                    })()} 
                                    size={28}
                                />
                                <span className="text-[9px] font-sans font-semibold text-text-secondary">
                                    {Math.round((hw.ram.used / hw.ram.total) * 100)}%
                                </span>
                                <span className="text-[8px] font-sans font-bold text-slate-400 tracking-wider">RAM</span>
                            </div>
                        )}
                    </div>
                )}

                {isFailed && hw.log && (
                    <button
                        onClick={() => setIsDetailsExpanded(prev => !prev)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-medium border-none cursor-pointer transition-colors shrink-0"
                    >
                        <span>{isDetailsExpanded ? 'Hide Details' : 'Details'}</span>
                        <span className="material-symbols-outlined text-[14px]">
                            {isDetailsExpanded ? 'expand_less' : 'expand_more'}
                        </span>
                    </button>
                )}
            </div>

            {/* Expandable Failure Details Drawer */}
            {isFailed && hw.log && isDetailsExpanded && (
                <div className="mt-3 pt-3 border-t border-border-dim animate-in fade-in slide-in-from-top-1 duration-200">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Error Output</span>
                        <button
                            onClick={handleCopyLog}
                            className="inline-flex items-center gap-1 text-[10px] text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-[13px]">
                                {copied ? 'check' : 'content_copy'}
                            </span>
                            <span>{copied ? 'Copied' : 'Copy'}</span>
                        </button>
                    </div>
                    <pre className="m-0 p-3 rounded-lg bg-panel text-rose-300/90 font-mono text-[11px] leading-relaxed max-h-48 overflow-auto custom-scrollbar select-text border-none whitespace-pre-wrap break-all">
                        {hw.log}
                    </pre>
                </div>
            )}
        </div>
    );
};
