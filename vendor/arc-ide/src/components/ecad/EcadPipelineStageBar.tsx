import React, { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';

const PIPELINE_STAGE_NAMES = [
    'Sync',
    'Size',
    'Place',
    'Route',
    'Polish',
    'Flood',
    'DRC',
    'Render',
] as const;

export const EcadPipelineStageBar: React.FC = () => {
    const progress = useEcadStore(useShallow((s) => s.autoLayoutProgress));
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        if (!progress) return;
        setNowMs(Date.now());
        const timer = window.setInterval(() => {
            setNowMs(Date.now());
        }, 100);
        return () => window.clearInterval(timer);
    }, [progress?.startedAtMs, progress?.stage, progress?.backendElapsedMs, Boolean(progress)]);

    if (!progress) return null;

    const total = Math.max(1, progress.totalStages);
    const current = Math.min(total, Math.max(1, progress.stage));
    const totalElapsedMs = Math.max(
        0,
        nowMs - progress.startedAtMs,
        typeof progress.backendElapsedMs === 'number' ? progress.backendElapsedMs : 0
    );
    const elapsedSec = totalElapsedMs / 1000;
    const shortLabel = PIPELINE_STAGE_NAMES[current - 1] || progress.label;

    return (
        <div
            className="absolute top-3 right-3 z-40 pointer-events-none select-none max-w-[calc(100%-24px)]"
            role="status"
            aria-live="polite"
            title={`Stage ${current}/${total}: ${progress.label}`}
        >
            <div
                className="rounded-[10px] bg-[#161B24] border-0 px-2.5 py-1.5 flex flex-col gap-1.5 w-[216px]"
                style={{ boxShadow: '0 8px 22px rgba(0, 0, 0, 0.5)' }}
            >
                <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <span className="material-symbols-outlined text-[13px] text-[#38BDF8] animate-spin shrink-0">
                            progress_activity
                        </span>
                        <span className="font-semibold text-white tabular-nums shrink-0">
                            {current}/{total}
                        </span>
                        <span className="text-[#CBD5E1] truncate">{shortLabel}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#94A3B8] tabular-nums shrink-0">
                        {elapsedSec.toFixed(1)}s
                    </span>
                </div>
                <div className="grid grid-cols-8 gap-0.5 w-full">
                    {Array.from({ length: total }, (_, idx) => {
                        const step = idx + 1;
                        const completed = step < current;
                        const active = step === current;
                        return (
                            <div
                                key={step}
                                className={`h-[3px] w-full rounded-full transition-colors duration-200 ${
                                    completed
                                        ? 'bg-[#10B981]'
                                        : active
                                          ? 'bg-[#2563EB] animate-pulse'
                                          : 'bg-[#222834]'
                                }`}
                            />
                        );
                    })}
                </div>
            </div>
        </div>
    );
};
