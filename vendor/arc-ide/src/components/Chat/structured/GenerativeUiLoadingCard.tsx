import React, { useMemo } from 'react';

export interface GenerativeUiLoadingCardProps {
    title?: string;
    icon?: string;
    raw?: string;
    type?: string;
    className?: string;
}

interface BlockMeta {
    subtitle: string;
    unit: string;
    fallbackIcon: string;
}

function getBlockMeta(type: string): BlockMeta {
    switch (type) {
        case 'mermaid':
            return { subtitle: 'Diagram Graph', unit: 'nodes', fallbackIcon: 'account_tree' };
        case 'viz':
            return { subtitle: 'Signal Telemetry', unit: 'pts', fallbackIcon: 'show_chart' };
        case 'chart':
        case 'chart-file':
            return { subtitle: 'Metric Chart', unit: 'rows', fallbackIcon: 'bar_chart' };
        case 'katex':
            return { subtitle: 'Math Expression', unit: 'syms', fallbackIcon: 'functions' };
        case 'item':
        case 'suggest':
        case 'basket':
            return { subtitle: 'Hardware Spec', unit: 'items', fallbackIcon: 'memory' };
        case 'proposal':
        case 'added':
        case 'removed':
        case 'image':
            return { subtitle: 'Action Stage', unit: 'steps', fallbackIcon: 'alt_route' };
        default:
            return { subtitle: 'HTML Blueprint', unit: 'lines', fallbackIcon: 'widgets' };
    }
}

/**
 * GenerativeUiLoadingCard — Calm, minimal space-telemetry blueprint placeholder
 * shown immediately when the streaming tokenizer detects an opening rich tag
 * (<arc-ui>, <html_render>, <mermaid>, <chart>, <viz>, etc.).
 *
 * Uses stable React keys (line number only) so characters never remount DOM rows.
 */
export const GenerativeUiLoadingCard: React.FC<GenerativeUiLoadingCardProps> = React.memo(({
    title = 'Live Component',
    icon,
    raw = '',
    type = 'arc-ui',
    className = '',
}) => {
    const meta = useMemo(() => getBlockMeta(type), [type]);

    const { lineCount, recentLines } = useMemo(() => {
        if (!raw) return { lineCount: 1, recentLines: [] as Array<{ lineNo: number; text: string }> };
        const split = raw.split(/\r?\n/);
        const count = Math.max(1, split.length);
        const slice = split.slice(-3);
        const startNo = split.length - slice.length + 1;
        return {
            lineCount: count,
            recentLines: slice.map((line, idx) => ({
                lineNo: startNo + idx,
                text: line.length > 76 ? line.slice(0, 73) + '...' : line,
            })),
        };
    }, [raw]);

    const displayIcon = icon || meta.fallbackIcon;

    return (
        <div
            className={`my-2.5 w-full bg-card rounded-[14px] border-0 shadow-[0_8px_24px_rgba(0,0,0,0.45)] overflow-hidden relative select-none animate-in fade-in duration-200 ${className}`}
        >
            {/* Ultra-thin top orbital horizon sweep (minimal space aesthetic, zero neon) */}
            <div className="relative h-[1.5px] w-full bg-white/[0.04] overflow-hidden" aria-hidden="true">
                <div className="arc-orbital-beam absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-slate-300/65 to-transparent" />
            </div>

            <div className="px-3.5 py-2.5">
                {/* Header row */}
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-elevated border-0 flex items-center justify-center shrink-0">
                            <span className="material-symbols-outlined text-[15px] text-slate-300">
                                {displayIcon}
                            </span>
                        </div>
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[12.5px] font-medium text-slate-100 truncate tracking-[-0.01em]">
                                {title}
                            </span>
                            <span className="text-slate-600 text-[10px] shrink-0" aria-hidden="true">·</span>
                            <span className="text-[11px] text-slate-400/80 shrink-0">
                                {meta.subtitle}
                            </span>
                        </div>
                    </div>

                    {/* Steady tabular-nums counter (no per-frame DOM remounts) */}
                    <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400/80 tabular-nums shrink-0">
                        <span>{lineCount}</span>
                        <span className="text-slate-500 font-sans text-[10.5px]">{meta.unit}</span>
                    </div>
                </div>

                {/* Live masked stream preview (stable key={item.lineNo} prevents jitter) */}
                {recentLines.length > 0 && (
                    <div className="mt-2.5 rounded-lg bg-panel border-0 px-2.5 py-2 relative overflow-hidden">
                        <div className="pointer-events-none absolute inset-x-0 top-0 h-2.5 bg-gradient-to-b from-panel to-transparent z-10" />
                        <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-[1.45]">
                            {recentLines.map((item, idx) => {
                                const isNewest = idx === recentLines.length - 1;
                                return (
                                    <div
                                        key={item.lineNo}
                                        className={`flex items-center gap-2.5 overflow-hidden ${isNewest ? 'arc-stream-reveal' : 'opacity-60'}`}
                                    >
                                        <span className="text-[10px] text-slate-500/70 w-5 text-right shrink-0 tabular-nums">
                                            {String(item.lineNo).padStart(2, '0')}
                                        </span>
                                        <span className="text-slate-300/90 truncate">
                                            {item.text || ' '}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
});

GenerativeUiLoadingCard.displayName = 'GenerativeUiLoadingCard';
