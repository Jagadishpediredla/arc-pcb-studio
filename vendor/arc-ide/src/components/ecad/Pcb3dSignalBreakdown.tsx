import React from 'react';
import {
    ALL_SIGNAL_NETS_KEY,
    type SimCrosstalkPair,
    type SimDiffPairSummary,
    type SimSignalNetSummary,
} from './pcb3dPowerThermalTypes';

interface Pcb3dSignalBreakdownProps {
    mode: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';
    signals: SimSignalNetSummary[];
    diffPairs: SimDiffPairSummary[];
    crosstalkPairs: SimCrosstalkPair[];
    selectedSignalNet: string | null;
    onSelectSignalNet: (net: string) => void;
    onSelectRef: (refdes: string) => void;
}

function roleDotColor(role: string): string {
    switch (role) {
        case 'comm':
            return 'bg-[#06B6D4]';
        case 'analog':
            return 'bg-[#F59E0B]';
        case 'connector':
            return 'bg-[#10B981]';
        default:
            return 'bg-[#A855F7]';
    }
}

export const Pcb3dSignalBreakdown: React.FC<Pcb3dSignalBreakdownProps> = ({
    mode,
    signals,
    diffPairs,
    crosstalkPairs,
    selectedSignalNet,
    onSelectSignalNet,
    onSelectRef,
}) => {
    const pickNet = (net: string, focusRef?: string) => {
        const next = selectedSignalNet === net ? ALL_SIGNAL_NETS_KEY : net;
        onSelectSignalNet(next);
        if (focusRef && next !== ALL_SIGNAL_NETS_KEY) {
            onSelectRef(focusRef);
        }
    };

    if (mode === 'sig_crosstalk') {
        return (
            <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                <div className="flex items-center justify-between px-0.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                        Coupled Trace Pairs
                    </span>
                    <span className="font-mono tabular-nums text-[10px] text-[#64748B]">
                        {crosstalkPairs.length}
                    </span>
                </div>
                {crosstalkPairs.length === 0 ? (
                    <div className="rounded-xl bg-[#12161F] px-3 py-2.5 text-[11px] text-[#10B981]">
                        No parallel spacing violations (&lt; 3W)
                    </div>
                ) : (
                    <div className="flex flex-col gap-1">
                        {crosstalkPairs.slice(0, 10).map((cp) => {
                            const selected =
                                selectedSignalNet === cp.netA || selectedSignalNet === cp.netB;
                            const sevDot =
                                cp.severity === 'high'
                                    ? 'bg-[#EF4444]'
                                    : cp.severity === 'warn'
                                      ? 'bg-[#F59E0B]'
                                      : 'bg-[#06B6D4]';
                            const pctTone =
                                cp.severity === 'high'
                                    ? 'text-[#EF4444]'
                                    : cp.severity === 'warn'
                                      ? 'text-[#F59E0B]'
                                      : 'text-[#38BDF8]';
                            return (
                                <button
                                    key={`${cp.netA}-${cp.netB}-${cp.layer}`}
                                    type="button"
                                    onClick={() => pickNet(cp.netA)}
                                    className={`w-full rounded-xl px-2.5 py-2 border-0 flex flex-col gap-1 cursor-pointer transition-colors text-left ${
                                        selected
                                            ? 'bg-[#222834] text-white'
                                            : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                                    }`}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <span className={`w-2 h-2 rounded-full shrink-0 ${sevDot}`} />
                                            <span className="font-mono text-[11px] font-semibold truncate">
                                                {cp.netA} ↔ {cp.netB}
                                            </span>
                                        </div>
                                        <span className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${pctTone}`}>
                                            {cp.couplingPct.toFixed(1)}%
                                        </span>
                                    </div>
                                    <div className="flex items-center justify-between text-[10px] font-mono text-[#94A3B8]">
                                        <span>{cp.layer}</span>
                                        <span>
                                            {cp.minGapMm.toFixed(2)}mm gap · {cp.parallelMm.toFixed(1)}mm run
                                        </span>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    }

    if (mode === 'sig_impedance') {
        const sortedByDelay = [...signals].sort(
            (a, b) => (b.delayPs ?? 0) - (a.delayPs ?? 0) || b.lengthMm - a.lengthMm
        );
        return (
            <div className="flex flex-col gap-2 shrink-0 pb-1">
                {diffPairs.length > 0 && (
                    <div className="flex flex-col gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                            Differential Pairs
                        </span>
                        {diffPairs.map((dp) => (
                            <button
                                key={dp.baseName}
                                type="button"
                                onClick={() => pickNet(dp.posNet)}
                                className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                    selectedSignalNet === dp.posNet || selectedSignalNet === dp.negNet
                                        ? 'bg-[#222834] text-white'
                                        : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                                }`}
                            >
                                <div className="flex flex-col min-w-0">
                                    <span className="font-mono text-[11px] font-semibold truncate">
                                        {dp.posNet} / {dp.negNet}
                                    </span>
                                    <span className="text-[10px] text-[#94A3B8]">
                                        {dp.protocol} · {dp.zDiffOhm ? `${dp.zDiffOhm.toFixed(0)}Ω diff` : 'Single'}
                                    </span>
                                </div>
                                <span
                                    className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${
                                        dp.skewMm > 1.5 ? 'text-[#F59E0B]' : 'text-[#10B981]'
                                    }`}
                                >
                                    Δ{dp.skewMm.toFixed(2)}mm
                                </span>
                            </button>
                        ))}
                    </div>
                )}

                <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between px-0.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                            Impedance & Delay
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-[#64748B]">
                            {sortedByDelay.length}
                        </span>
                    </div>
                    {sortedByDelay.slice(0, 12).map((s) => {
                        const selected = selectedSignalNet === s.net;
                        return (
                            <button
                                key={s.net}
                                type="button"
                                onClick={() => pickNet(s.net, s.driverRefs[0] || s.refs[0])}
                                className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                    selected
                                        ? 'bg-[#222834] text-white'
                                        : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                                }`}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${roleDotColor(s.role)}`} />
                                    <span className="font-mono text-[11px] font-semibold truncate">
                                        {s.net}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2 font-mono tabular-nums text-[10px] shrink-0">
                                    <span className="text-[#38BDF8]">
                                        {s.z0Ohm !== null ? `${s.z0Ohm.toFixed(0)}Ω` : '—'}
                                    </span>
                                    <span className="text-[#94A3B8]">{s.delayPs.toFixed(0)}ps</span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-1.5 shrink-0 pb-1">
            <div className="flex items-center justify-between px-0.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                    Signals & Buses
                </span>
                <span className="font-mono tabular-nums text-[10px] text-[#64748B]">
                    {signals.length}
                </span>
            </div>
            <div className="flex flex-col gap-1">
                {signals.slice(0, 16).map((s) => {
                    const selected = selectedSignalNet === s.net;
                    const targets = s.refs.filter((r) => !s.driverRefs.includes(r));
                    const pathLabel =
                        s.driverRefs.length > 0 && targets.length > 0
                            ? `${s.driverRefs[0]} → ${targets.slice(0, 2).join(', ')}`
                            : s.refs.slice(0, 3).join(', ');
                    return (
                        <button
                            key={s.net}
                            type="button"
                            onClick={() => pickNet(s.net, s.driverRefs[0] || s.refs[0])}
                            className={`w-full rounded-xl px-2.5 py-2 border-0 flex flex-col gap-1 cursor-pointer transition-colors text-left ${
                                selected
                                    ? 'bg-[#222834] text-white'
                                    : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${roleDotColor(s.role)}`} />
                                    <span className="font-mono text-[11px] font-semibold truncate">
                                        {s.net}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded bg-[#222834] text-[9.5px] font-mono text-[#CBD5E1] shrink-0">
                                        {s.protocol}
                                    </span>
                                </div>
                                <span className="font-mono tabular-nums text-[10.5px] text-[#94A3B8] shrink-0">
                                    {s.lengthMm.toFixed(1)}mm
                                </span>
                            </div>
                            {pathLabel && (
                                <div className="flex items-center justify-between gap-2 text-[10px] text-[#94A3B8] font-mono">
                                    <span className="truncate">{pathLabel}</span>
                                    <span className="shrink-0">
                                        {s.viaCount > 0 ? `${s.viaCount}v` : 'Top'}
                                    </span>
                                </div>
                            )}
                            {s.checks.length > 0 && (
                                <div className="text-[10px] text-[#F59E0B] truncate">
                                    {s.checks[0]}
                                </div>
                            )}
                        </button>
                    );
                })}
            </div>
        </div>
    );
};
