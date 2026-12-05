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
    const stageElapsedSec = Math.max(
        0,
        (nowMs - (progress.stageStartedAtMs ?? progress.startedAtMs)) / 1000
    );

    return (
        <div
            className="absolute top-3 right-3 z-40 pointer-events-none select-none max-w-[calc(100%-24px)]"
            role="status"
            aria-live="polite"
        >
            <div
                className="rounded-xl bg-[#161B24] border-0 px-3.5 py-2.5 flex flex-col gap-2 min-w-[320px] max-w-[440px]"
                style={{ boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)' }}
            >
                <div className="flex items-center justify-between gap-3 text-[12px]">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="material-symbols-outlined text-[15px] text-[#38BDF8] animate-spin shrink-0">
                            progress_activity
                        </span>
                        <span className="font-semibold text-white tabular-nums shrink-0">
                            Stage {current}/{total}
                        </span>
                        <span className="text-[#CBD5E1] truncate">{progress.label}</span>
                    </div>
                    <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums shrink-0">
                        {stageElapsedSec >= 0.5 && current > 1
                            ? `${stageElapsedSec.toFixed(1)}s · ${elapsedSec.toFixed(1)}s`
                            : `${elapsedSec.toFixed(1)}s`}
                    </span>
                </div>
                <div className="grid grid-cols-8 gap-1 w-full">
                    {Array.from({ length: total }, (_, idx) => {
                        const step = idx + 1;
                        const completed = step < current;
                        const active = step === current;
                        const shortName = PIPELINE_STAGE_NAMES[idx] ?? `S${step}`;
                        return (
                            <div key={step} className="flex flex-col items-center gap-1 min-w-0">
                                <div
                                    className={`h-1 w-full rounded-full transition-colors duration-200 ${
                                        completed
                                            ? 'bg-[#10B981]'
                                            : active
                                              ? 'bg-[#2563EB] animate-pulse'
                                              : 'bg-[#222834]'
                                    }`}
                                />
                                <span
                                    className={`text-[9px] leading-none truncate w-full text-center font-medium ${
                                        completed
                                            ? 'text-[#10B981]'
                                            : active
                                              ? 'text-white'
                                              : 'text-[#64748B]'
                                    }`}
                                >
                                    {shortName}
                                </span>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};
