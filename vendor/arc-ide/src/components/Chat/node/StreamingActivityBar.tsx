import React from 'react';

export interface StreamingActivityBarProps {
    mode: 'active' | 'completed';
    label?: string;
    elapsedSec?: number;
    durationLabel?: string;
}

export function formatTelemetryDuration(totalSec: number): string {
    const safe = Math.max(0, Math.floor(totalSec));
    if (safe >= 60) {
        const mins = Math.floor(safe / 60);
        const secs = safe % 60;
        return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
    }
    return `${safe}s`;
}

/**
 * StreamingActivityBar — Minimal space-telemetry activity indicator.
 * Replaces duplicate working/thinking badges and bracketed "(12s)" timers
 * with a single, calm horizontal orbital light-beam and tabular-nums readout.
 */
export const StreamingActivityBar: React.FC<StreamingActivityBarProps> = React.memo(({
    mode,
    label,
    elapsedSec = 0,
    durationLabel,
}) => {
    if (mode === 'completed') {
        if (!durationLabel) return null;
        return (
            <div className="flex w-full items-center gap-2 py-0.5 pl-0.5 mt-1.5 mb-1 select-none opacity-55 hover:opacity-95 transition-opacity duration-200">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400/70 shrink-0" />
                <span className="text-[11px] font-medium text-slate-400 tracking-[0.01em]">
                    Completed
                </span>
                <span className="text-slate-600 text-[10px]" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-slate-400/85 tabular-nums">
                    {durationLabel}
                </span>
            </div>
        );
    }

    const cleanLabel = (label || 'Thinking').replace(/\.{3,}$/, '').trim() || 'Thinking';
    const showElapsed = elapsedSec > 0;

    return (
        <div className="flex w-full items-center gap-2.5 py-1.5 pl-0.5 mt-1.5 mb-1 select-none animate-in fade-in duration-200">
            {/* Minimal space-telemetry orbital beam (zero neon) */}
            <div className="relative w-7 h-[2px] rounded-full bg-white/[0.08] overflow-hidden shrink-0" aria-hidden="true">
                <div className="arc-orbital-beam absolute inset-y-0 left-0 w-3.5 rounded-full bg-gradient-to-r from-transparent via-slate-200/85 to-transparent" />
            </div>

            <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11.5px] font-medium text-text-secondary tracking-[0.01em] truncate">
                    {cleanLabel}
                </span>
                {showElapsed && (
                    <>
                        <span className="text-slate-600 text-[10px] shrink-0" aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-slate-400/75 tabular-nums shrink-0">
                            {formatTelemetryDuration(elapsedSec)}
                        </span>
                    </>
                )}
            </div>
        </div>
    );
});

StreamingActivityBar.displayName = 'StreamingActivityBar';
