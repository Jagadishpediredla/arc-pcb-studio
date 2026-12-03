import React, { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import type { EcadAutoLayoutTimings } from '../../stores/ecad/ecadTypes';

interface EcadTimingReportPopoverProps {
    timings: EcadAutoLayoutTimings;
    onClose: () => void;
}

const fmtMs = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(2)}s`;

export const EcadTimingReportPopover: React.FC<EcadTimingReportPopoverProps> = ({
    timings,
    onClose,
}) => {
    const [copied, setCopied] = useState(false);
    const stages = timings.stages && timings.stages.length > 0
        ? timings.stages
        : [
            { stage: 3, label: 'Auto-Place Components', durationMs: timings.placementMs },
            { stage: 4, label: 'FastRoute Autorouting', durationMs: timings.routingMs },
        ];
    const maxMs = Math.max(1, ...stages.map((s) => s.durationMs));

    const title = timings.reportTitle || 'Timing Report';
    const handleCopy = () => {
        const lines = [
            title,
            `Total: ${fmtMs(timings.totalMs)} | Routing: ${fmtMs(timings.routingMs)}${timings.placementMs > 0 ? ` | Placement/Transform: ${fmtMs(timings.placementMs)}` : ''}${timings.ecoRetries ? ` | ECO Retries: ${timings.ecoRetries}` : ''}`,
            timings.movedRefs?.length
                ? `Moved: ${timings.movedRefs.join(', ')} | Dirty Nets: ${timings.dirtyNets?.length ?? 0} (${(timings.dirtyNets || []).join(', ')}) | Frozen: ${timings.frozenNetsCount ?? 0}`
                : '',
            typeof timings.uiStallCount === 'number'
                ? `UI Stalls: ${timings.uiStallCount} (max ${Math.round(timings.maxUiStallMs || 0)}ms)`
                : '',
            timings.boardWidthMm && timings.boardHeightMm
                ? `Board: ${timings.boardWidthMm.toFixed(1)} x ${timings.boardHeightMm.toFixed(1)} mm (${timings.partsCount || 0} parts, ${timings.netsCount || 0} nets)`
                : '',
            ...stages.map((s) => `  ${s.stage}. ${s.label}: ${fmtMs(s.durationMs)}${s.detail ? ` (${s.detail})` : ''}`),
            `Sum (1-${stages.length}): ${fmtMs(stages.reduce((acc, st) => acc + st.durationMs, 0))} | Total: ${fmtMs(timings.totalMs)}`,
        ].filter(Boolean);
        navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
    };

    const hasMetaRow = Boolean(
        timings.boardWidthMm ||
            timings.ecoRetries ||
            timings.movedRefs?.length ||
            typeof timings.uiStallCount === 'number'
    );

    return (
        <div
            data-testid="ecad-timing-report-popover"
            className="absolute bottom-8 left-4 z-50 w-[420px] max-h-[70vh] overflow-y-auto rounded-xl bg-[#161B24] p-3.5 text-[#E2E8F0] shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
        >
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                    <span className="text-[12px] font-semibold tracking-tight text-white">{title}</span>
                    <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
                        {fmtMs(timings.totalMs)}
                    </span>
                </div>
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={handleCopy}
                        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[10px] font-medium text-[#CBD5E1] transition-colors cursor-pointer"
                    >
                        {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>

            {hasMetaRow ? (
                <div className="flex flex-col gap-1 text-[10px] font-mono text-[#94A3B8] mb-2.5 px-2 py-1.5 rounded-lg bg-[#12161F]">
                    {(timings.boardWidthMm || timings.ecoRetries) && (
                        <div className="flex items-center justify-between">
                            <span>
                                {timings.boardWidthMm && timings.boardHeightMm
                                    ? `${timings.boardWidthMm.toFixed(1)} × ${timings.boardHeightMm.toFixed(1)} mm`
                                    : 'Board Ready'}
                            </span>
                            <span>
                                {timings.partsCount ? `${timings.partsCount}P · ${timings.netsCount || 0}N` : ''}
                                {timings.ecoRetries ? ` · ${timings.ecoRetries} ECO` : ''}
                            </span>
                        </div>
                    )}
                    {timings.movedRefs?.length ? (
                        <div className="flex items-center justify-between text-[#CBD5E1]">
                            <span className="truncate pr-2">
                                Moved: {timings.movedRefs.join(', ')}
                            </span>
                            <span className="shrink-0">
                                {timings.dirtyNets?.length ?? 0} routed · {timings.frozenNetsCount ?? 0} frozen
                            </span>
                        </div>
                    ) : null}
                    {typeof timings.uiStallCount === 'number' && (
                        <div className="flex items-center justify-between">
                            <span>Main-Thread UI Stalls</span>
                            <span className={timings.uiStallCount > 0 ? 'text-[#FBBF24]' : 'text-emerald-400'}>
                                {timings.uiStallCount} ({Math.round(timings.maxUiStallMs || 0)}ms max)
                            </span>
                        </div>
                    )}
                </div>
            ) : null}

            <div className="space-y-1.5">
                {stages.map((st) => {
                    const pct = Math.max(3, Math.round((st.durationMs / maxMs) * 100));
                    return (
                        <div key={`${st.stage}-${st.label}`} className="text-[11px]">
                            <div className="flex items-center justify-between mb-0.5">
                                <span className="text-[#CBD5E1] truncate pr-2">
                                    <span className="text-[#64748B] font-mono mr-1.5">{st.stage}.</span>
                                    {st.label}
                                    {st.detail ? <span className="text-[#64748B] ml-1">({st.detail})</span> : null}
                                </span>
                                <span className="font-mono text-[#E2E8F0] tabular-nums shrink-0">
                                    {fmtMs(st.durationMs)}
                                </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-[#12161F] overflow-hidden">
                                <div
                                    className="h-full rounded-full bg-[#3B82F6]"
                                    style={{ width: `${pct}%` }}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
            <div className="mt-2.5 px-2 py-1.5 rounded-lg bg-[#12161F] flex items-center justify-between text-[11px] font-mono">
                <span className="text-[#94A3B8]">Total Sum (1-{stages.length})</span>
                <span className="text-emerald-400 tabular-nums">
                    {fmtMs(stages.reduce((acc, st) => acc + st.durationMs, 0))}
                </span>
            </div>
        </div>
    );
};
