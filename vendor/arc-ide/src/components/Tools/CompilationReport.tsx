import React, { useEffect } from 'react';

interface CompileStats {
    flash: { used: number; max: number };
    ram: { used: number; max: number };
}

interface CompilationReportProps {
    stats: CompileStats;
    duration: number;
    success: boolean;
    boardName?: string;
    sketchName?: string;
    onShowHistory?: () => void;
    onDismiss?: () => void;
}

export const MiniRing: React.FC<{ percentage: number; color: string; size?: number }> = ({
    percentage, color, size = 32
}) => {
    const radius = (size - 6) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (percentage / 100) * circumference;

    return (
        <svg width={size} height={size} className="transform -rotate-90">
            <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="transparent"
                stroke="rgba(255,255,255,0.1)"
                strokeWidth="3"
            />
            <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="transparent"
                stroke={color}
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={offset}
                style={{ transition: 'stroke-dashoffset 0.5s ease' }}
            />
        </svg>
    );
};

export const CompilationReport: React.FC<CompilationReportProps> = ({
    stats, duration, success, boardName, sketchName, onDismiss
}) => {
    const flashPercent = stats.flash.max > 0 ? (stats.flash.used / stats.flash.max) * 100 : 0;
    const ramPercent = stats.ram.max > 0 ? (stats.ram.used / stats.ram.max) * 100 : 0;

    const getColor = (percent: number) => {
        if (percent < 70) return '#22c55e';
        if (percent < 90) return '#eab308';
        return '#ef4444';
    };

    const formatBytes = (bytes: number) => {
        if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${bytes} B`;
    };

    // Auto-dismiss after 7 seconds
    useEffect(() => {
        const timer = setTimeout(() => {
            onDismiss?.();
        }, 7000);
        return () => clearTimeout(timer);
    }, [onDismiss]);

    // Get just the filename, not the full path
    const fileName = sketchName?.split('/').pop()?.split('\\').pop() || 'Sketch';

    return (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[100] animate-in fade-in slide-in-from-bottom-3 duration-200">
            <div className="bg-[#0c0d12]/95 backdrop-blur-2xl border border-white/10 rounded-xl px-4 py-3 shadow-2xl flex items-center gap-4 min-w-[420px]">
                {/* Status Icon */}
                <span className={`material-symbols-outlined text-2xl shrink-0 ${success ? 'text-green-400' : 'text-red-400'}`}>
                    {success ? 'check_circle' : 'error'}
                </span>

                {/* Info */}
                <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-white truncate font-sans">{fileName}</div>
                    <div className="text-[10px] text-text-tertiary">
                        {boardName || 'Target Board'} • {(duration / 1000).toFixed(1)}s
                    </div>
                </div>

                {/* Mini Progress Rings with Tooltips */}
                <div className="flex items-center gap-3.5">
                    <div 
                        className="flex flex-col items-center cursor-help"
                        data-tooltip={`Flash Memory: ${formatBytes(stats.flash.used)} / ${formatBytes(stats.flash.max)} (${flashPercent.toFixed(1)}%)`}
                    >
                        <MiniRing percentage={flashPercent} color={getColor(flashPercent)} size={30} />
                        <span className="text-[9px] font-sans text-text-tertiary mt-0.5">{flashPercent.toFixed(0)}% Flash</span>
                    </div>
                    <div 
                        className="flex flex-col items-center cursor-help"
                        data-tooltip={`SRAM Memory: ${formatBytes(stats.ram.used)} / ${formatBytes(stats.ram.max)} (${ramPercent.toFixed(1)}%)`}
                    >
                        <MiniRing percentage={ramPercent} color={getColor(ramPercent)} size={30} />
                        <span className="text-[9px] font-sans text-text-tertiary mt-0.5">{ramPercent.toFixed(0)}% RAM</span>
                    </div>
                </div>

                {/* 1-Click AI Memory Optimization Action */}
                {(flashPercent > 70 || ramPercent > 70) && (
                    <button
                        onClick={() => {
                            window.dispatchEvent(new CustomEvent('mention-to-ai', {
                                detail: {
                                    type: 'firmware-memory',
                                    content: `Firmware Memory Footprint Analysis for ${fileName} on ${boardName}:\n- Flash: ${formatBytes(stats.flash.used)} / ${formatBytes(stats.flash.max)} (${flashPercent.toFixed(1)}%)\n- RAM: ${formatBytes(stats.ram.used)} / ${formatBytes(stats.ram.max)} (${ramPercent.toFixed(1)}%)\n\nPlease review the active sketch code and suggest concrete optimizations to reduce Flash ROM and dynamic SRAM consumption (e.g. F() macro strings, PROGMEM constants, integer sizes, buffer reductions).`,
                                    label: `Memory: ${flashPercent.toFixed(0)}% Flash, ${ramPercent.toFixed(0)}% RAM`
                                }
                            }));
                            onDismiss?.();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[10px] font-semibold transition-all flex items-center gap-1 shrink-0"
                        data-tooltip="Analyze memory bottlenecks and optimize with AI"
                    >
                        <span className="material-symbols-outlined text-xs">auto_awesome</span>
                        Optimize
                    </button>
                )}

                {/* Dismiss */}
                <button
                    onClick={onDismiss}
                    className="text-text-tertiary hover:text-white transition-colors p-1 -mr-1 rounded-lg hover:bg-white/5"
                    data-tooltip="Dismiss"
                >
                    <span className="material-symbols-outlined text-sm">close</span>
                </button>
            </div>
        </div>
    );
};

