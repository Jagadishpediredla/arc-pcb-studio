import React from 'react';
import {
    ALL_SIGNAL_NETS_KEY,
    type SimCrosstalkPair,
    type SimDiffPairSummary,
    type SimSignalNetSummary,
} from './pcb3dPowerThermalTypes';

const CARD_SHADOW = { boxShadow: '0 8px 20px rgba(0, 0, 0, 0.45)' } as const;

interface Pcb3dSignalBreakdownProps {
    mode: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';
    signals: SimSignalNetSummary[];
    diffPairs: SimDiffPairSummary[];
    crosstalkPairs: SimCrosstalkPair[];
    selectedSignalNet: string | null;
    onSelectSignalNet: (net: string) => void;
    onClearRef: () => void;
}

function roleDotColor(role: string): string {
    switch (role) {
        case 'comm':
            return '#06B6D4';
        case 'analog':
            return '#F59E0B';
        case 'connector':
            return '#10B981';
        default:
            return '#A855F7';
    }
}

export const Pcb3dSignalBreakdown: React.FC<Pcb3dSignalBreakdownProps> = ({
    mode,
    signals,
    diffPairs,
    crosstalkPairs,
    selectedSignalNet,
    onSelectSignalNet,
    onClearRef,
}) => {
    const pickNet = (net: string) => {
        const next = selectedSignalNet === net ? ALL_SIGNAL_NETS_KEY : net;
        onSelectSignalNet(next);
        onClearRef();
    };

    if (mode === 'sig_crosstalk') {
        return (
            <div className="rounded-xl bg-[#161B24] p-2.5 flex flex-col gap-1.5 shrink-0" style={CARD_SHADOW}>
                <div className="flex items-center justify-between px-1.5">
                    <span className="text-[11px] font-semibold text-[#CBD5E1]">Coupled Pairs</span>
                    {selectedSignalNet ? (
                        <button
                            type="button"
                            onClick={() => onSelectSignalNet(ALL_SIGNAL_NETS_KEY)}
                            className="text-[10.5px] font-medium text-[#38BDF8] hover:text-white bg-transparent border-0 cursor-pointer"
                        >
                            Reset
                        </button>
                    ) : (
                        <span className="font-mono tabular-nums text-[10.5px] text-[#64748B]">
                            {crosstalkPairs.length}
                        </span>
                    )}
                </div>
                {crosstalkPairs.length === 0 ? (
                    <div className="px-1.5 py-2 text-[11px] text-[#94A3B8]">None</div>
                ) : (
                    <div className="flex flex-col gap-0.5">
                        {crosstalkPairs.slice(0, 14).map((cp) => {
                            const selected =
                                selectedSignalNet === cp.netA || selectedSignalNet === cp.netB;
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
                                    className={`w-full rounded-lg px-2 py-1.5 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                        selected
                                            ? 'bg-[#222834] text-white'
                                            : 'bg-transparent hover:bg-[#1E2430] text-[#E2E8F0]'
                                    }`}
                                >
                                    <span className="font-mono text-[11px] font-medium truncate">
                                        {cp.netA} ↔ {cp.netB}
                                    </span>
                                    <span
                                        className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${pctTone}`}
                                    >
                                        {(cp.couplingPct ?? 0).toFixed(0)}%
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    }

    if (mode === 'sig_impedance') {
        return (
            <>
                {diffPairs.length > 0 && (
                    <div
                        className="rounded-xl bg-[#161B24] p-2.5 flex flex-col gap-1.5 shrink-0"
                        style={CARD_SHADOW}
                    >
                        <div className="flex items-center justify-between px-1.5">
                            <span className="text-[11px] font-semibold text-[#CBD5E1]">Diff Pairs</span>
                            <span className="font-mono tabular-nums text-[10.5px] text-[#64748B]">
                                {diffPairs.length}
                            </span>
                        </div>
                        <div className="flex flex-col gap-0.5">
                            {diffPairs.map((dp) => (
                                <button
                                    key={dp.baseName}
                                    type="button"
                                    onClick={() => pickNet(dp.posNet)}
                                    className={`w-full rounded-lg px-2 py-1.5 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                        selectedSignalNet === dp.posNet || selectedSignalNet === dp.negNet
                                            ? 'bg-[#222834] text-white'
                                            : 'bg-transparent hover:bg-[#1E2430] text-[#E2E8F0]'
                                    }`}
                                >
                                    <span className="font-mono text-[11px] font-medium truncate">
                                        {dp.posNet} / {dp.negNet}
                                    </span>
                                    <span
                                        className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${
                                            dp.skewMm > 1.5 ? 'text-[#F59E0B]' : 'text-[#CBD5E1]'
                                        }`}
                                    >
                                        {typeof dp.zDiffOhm === 'number' ? `${dp.zDiffOhm.toFixed(0)}Ω` : `Δ${(dp.skewMm ?? 0).toFixed(1)}`}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                <div
                    className="rounded-xl bg-[#161B24] p-2.5 flex flex-col gap-1.5 shrink-0"
                    style={CARD_SHADOW}
                >
                    <div className="flex items-center justify-between px-1.5">
                        <span className="text-[11px] font-semibold text-[#CBD5E1]">Traces</span>
                        {selectedSignalNet ? (
                            <button
                                type="button"
                                onClick={() => onSelectSignalNet(ALL_SIGNAL_NETS_KEY)}
                                className="text-[10.5px] font-medium text-[#38BDF8] hover:text-white bg-transparent border-0 cursor-pointer"
                            >
                                Reset
                            </button>
                        ) : (
                            <span className="font-mono tabular-nums text-[10.5px] text-[#64748B]">
                                {signals.length}
                            </span>
                        )}
                    </div>
                    <div className="flex flex-col gap-0.5">
                        {signals.slice(0, 18).map((s) => {
                            const selected = selectedSignalNet === s.net;
                            return (
                                <button
                                    key={s.net}
                                    type="button"
                                    onClick={() => pickNet(s.net)}
                                    className={`w-full rounded-lg px-2 py-1.5 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                        selected
                                            ? 'bg-[#222834] text-white'
                                            : 'bg-transparent hover:bg-[#1E2430] text-[#E2E8F0]'
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0">
                                        <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: roleDotColor(s.role) }}
                                        />
                                        <span className="font-mono text-[11px] font-medium truncate">
                                            {s.net}
                                        </span>
                                    </span>
                                    <span className="font-mono tabular-nums text-[11px] text-[#38BDF8] shrink-0">
                                        {typeof s.z0Ohm === 'number' ? `${s.z0Ohm.toFixed(0)}Ω` : '—'}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            </>
        );
    }

    return (
        <div className="rounded-xl bg-[#161B24] p-2.5 flex flex-col gap-1.5 shrink-0" style={CARD_SHADOW}>
            <div className="flex items-center justify-between px-1.5">
                <span className="text-[11px] font-semibold text-[#CBD5E1]">Signal Paths</span>
                {selectedSignalNet ? (
                    <button
                        type="button"
                        onClick={() => onSelectSignalNet(ALL_SIGNAL_NETS_KEY)}
                        className="text-[10.5px] font-medium text-[#38BDF8] hover:text-white bg-transparent border-0 cursor-pointer"
                    >
                        Reset
                    </button>
                ) : (
                    <span className="font-mono tabular-nums text-[10.5px] text-[#64748B]">
                        {signals.length}
                    </span>
                )}
            </div>
            <div className="flex flex-col gap-0.5">
                {signals.slice(0, 24).map((s) => {
                    const selected = selectedSignalNet === s.net;
                    const targets = s.refs.filter((r) => !s.driverRefs.includes(r));
                    const routeText =
                        s.driverRefs.length > 0 && targets.length > 0
                            ? `${s.driverRefs[0]} → ${targets[0]}`
                            : s.refs.length >= 2
                              ? `${s.refs[0]} → ${s.refs[1]}`
                              : s.refs[0] ?? '';
                    return (
                        <button
                            key={s.net}
                            type="button"
                            onClick={() => pickNet(s.net)}
                            className={`w-full rounded-lg px-2 py-1.5 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                selected
                                    ? 'bg-[#222834] text-white'
                                    : 'bg-transparent hover:bg-[#1E2430] text-[#E2E8F0]'
                            }`}
                        >
                            <span className="flex items-center gap-2 min-w-0">
                                <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: roleDotColor(s.role) }}
                                />
                                <span className="font-mono text-[11px] font-medium truncate">
                                    {s.net}
                                </span>
                            </span>
                            {routeText && (
                                <span className="font-mono text-[10.5px] text-[#94A3B8] shrink-0">
                                    {routeText}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
        </div>
    );
};
