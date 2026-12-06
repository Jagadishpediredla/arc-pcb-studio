import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import {
    ALL_SIGNAL_NETS_KEY,
    type PowerThermalSimResult,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';
import { Pcb3dSignalBreakdown } from './Pcb3dSignalBreakdown';

const SIG_MODES: ReadonlyArray<{
    id: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';
    label: string;
    icon: string;
}> = [
    { id: 'sig_buses', label: 'Buses', icon: 'hub' },
    { id: 'sig_impedance', label: 'Z₀ / Delay', icon: 'timeline' },
    { id: 'sig_crosstalk', label: 'Crosstalk', icon: 'compare_arrows' },
];

const ROLE_CHIPS: ReadonlyArray<{
    id: SimSignalRole;
    label: string;
    dot?: string;
}> = [
    { id: 'all', label: 'All' },
    { id: 'comm', label: 'Comm', dot: 'bg-[#06B6D4]' },
    { id: 'digital', label: 'Digital', dot: 'bg-[#A855F7]' },
    { id: 'analog', label: 'Analog', dot: 'bg-[#F59E0B]' },
    { id: 'connector', label: 'Conn', dot: 'bg-[#10B981]' },
];

export const Pcb3dSignalPanel: React.FC<{ result: PowerThermalSimResult }> = ({ result }) => {
    const {
        mode,
        signalFilter,
        selectedSignalNet,
        setMode,
        setSignalFilter,
        setSignalNet,
        selectRef,
    } = useEcadStore(
        useShallow((s) => ({
            mode: s.pcbSimMode,
            signalFilter: s.pcbSimSignalFilter,
            selectedSignalNet: s.pcbSimSignalNet,
            setMode: s.setPcbSimMode,
            setSignalFilter: s.setPcbSimSignalFilter,
            setSignalNet: s.setPcbSimSignalNet,
            selectRef: s.selectRef,
        }))
    );

    const sigMode: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk' =
        mode === 'sig_impedance' || mode === 'sig_crosstalk' ? mode : 'sig_buses';

    const signals = result.signals ?? [];
    const diffPairs = result.diffPairs ?? [];
    const crosstalkPairs = result.crosstalkPairs ?? [];

    const roleCounts = useMemo(() => {
        const counts = { all: signals.length, comm: 0, digital: 0, analog: 0, connector: 0 };
        for (const s of signals) {
            if (s.role === 'comm') counts.comm += 1;
            else if (s.role === 'analog') counts.analog += 1;
            else if (s.role === 'connector') counts.connector += 1;
            else counts.digital += 1;
        }
        return counts;
    }, [signals]);

    const filteredSignals = useMemo(
        () =>
            signalFilter === 'all' ? signals : signals.filter((s) => s.role === signalFilter),
        [signals, signalFilter]
    );

    const totalLenMm = useMemo(
        () => filteredSignals.reduce((sum, s) => sum + s.lengthMm, 0),
        [filteredSignals]
    );

    const { avgZ0, minZ0, maxZ0 } = useMemo(() => {
        const zVals = filteredSignals.map((s) => s.z0Ohm).filter((v): v is number => v !== null);
        if (zVals.length === 0) return { avgZ0: 0, minZ0: 40, maxZ0: 100 };
        return {
            avgZ0: zVals.reduce((a, b) => a + b, 0) / zVals.length,
            minZ0: Math.min(...zVals),
            maxZ0: Math.max(...zVals),
        };
    }, [filteredSignals]);

    const alertCount = useMemo(() => {
        const checkCount = filteredSignals.reduce((n, s) => n + s.checks.length, 0);
        return checkCount + crosstalkPairs.filter((c) => c.severity !== 'ok').length;
    }, [filteredSignals, crosstalkPairs]);

    const singleFocused =
        selectedSignalNet && selectedSignalNet !== ALL_SIGNAL_NETS_KEY ? selectedSignalNet : null;

    if (signals.length === 0) {
        return (
            <div className="rounded-xl bg-[#12161F] px-3 py-4 text-center text-[11px] text-[#94A3B8]">
                No routed signal traces found
            </div>
        );
    }

    return (
        <>
            <div className="flex flex-col gap-1.5 shrink-0">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                    Signal View
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                    {SIG_MODES.map((m) => {
                        const active = sigMode === m.id;
                        return (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => setMode(m.id)}
                                className={`rounded-xl px-2 py-2 border-0 flex flex-col items-center gap-1 cursor-pointer transition-colors ${
                                    active
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-[#12161F] hover:bg-[#222834] text-[#CBD5E1]'
                                }`}
                                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
                            >
                                <span
                                    className={`material-symbols-outlined text-[16px] ${
                                        active ? 'text-white' : 'text-[#94A3B8]'
                                    }`}
                                >
                                    {m.icon}
                                </span>
                                <span className="text-[11px] font-semibold truncate">{m.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div
                className="rounded-xl bg-[#12161F] px-3 py-2.5 flex flex-col gap-2 shrink-0"
                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
            >
                {sigMode === 'sig_buses' ? (
                    <>
                        <span className="text-[11px] font-medium text-[#E2E8F0]">
                            Comm buses &amp; I/O animate packet flow
                        </span>
                        <div className="grid grid-cols-4 gap-1 text-[10px] text-[#CBD5E1]">
                            <div className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#06B6D4] shrink-0" />
                                <span className="truncate">Comm</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#A855F7] shrink-0" />
                                <span className="truncate">Digital</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#F59E0B] shrink-0" />
                                <span className="truncate">Analog</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                                <span className="truncate">Conn</span>
                            </div>
                        </div>
                    </>
                ) : sigMode === 'sig_impedance' ? (
                    <>
                        <span className="text-[11px] font-medium text-[#E2E8F0]">
                            Stackup microstrip &amp; stripline Z₀
                        </span>
                        <div className="flex items-center gap-2">
                            <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                                {minZ0.toFixed(0)}Ω
                            </span>
                            <div
                                className="flex-1 h-2 rounded-full"
                                style={{
                                    background:
                                        'linear-gradient(90deg, #2563EB 0%, #06B6D4 40%, #F59E0B 74%, #F43F5E 100%)',
                                }}
                            />
                            <span className="font-mono tabular-nums text-[10px] text-[#E2E8F0] font-semibold shrink-0">
                                {maxZ0.toFixed(0)}Ω
                            </span>
                        </div>
                    </>
                ) : (
                    <>
                        <span className="text-[11px] font-medium text-[#E2E8F0]">
                            Parallel copper &lt; 3W spacing coupling
                        </span>
                        <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">Low</span>
                            <div
                                className="flex-1 h-2 rounded-full"
                                style={{
                                    background:
                                        'linear-gradient(90deg, #06B6D4 0%, #F59E0B 55%, #EF4444 100%)',
                                }}
                            />
                            <span className="font-mono text-[10px] text-[#E2E8F0] font-semibold shrink-0">
                                High
                            </span>
                        </div>
                    </>
                )}
            </div>

            <div className="flex flex-col gap-1.5 shrink-0">
                <div className="flex items-center justify-between px-0.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                        Pin &amp; Net Categories
                    </span>
                    {singleFocused && (
                        <button
                            type="button"
                            onClick={() => setSignalNet(ALL_SIGNAL_NETS_KEY)}
                            className="text-[10px] font-medium text-[#38BDF8] hover:text-white bg-transparent border-0 cursor-pointer"
                        >
                            Show All
                        </button>
                    )}
                </div>
                <div className="flex flex-wrap gap-1">
                    {ROLE_CHIPS.map((c) => {
                        const active = signalFilter === c.id;
                        const cnt = roleCounts[c.id];
                        return (
                            <button
                                key={c.id}
                                type="button"
                                onClick={() => setSignalFilter(c.id)}
                                className={`h-7 px-2 rounded-lg border-0 flex items-center gap-1.5 text-[10.5px] font-medium cursor-pointer transition-colors ${
                                    active
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-[#12161F] hover:bg-[#222834] text-[#CBD5E1]'
                                }`}
                            >
                                {c.dot && <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />}
                                <span>{c.label}</span>
                                <span
                                    className={`font-mono tabular-nums text-[9.5px] ${
                                        active ? 'text-white/80' : 'text-[#64748B]'
                                    }`}
                                >
                                    {cnt}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 shrink-0">
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Signal Nets</span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#E2E8F0]">
                        {filteredSignals.length}
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Copper Length</span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#CBD5E1]">
                        {totalLenMm.toFixed(0)} mm
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">
                        {diffPairs.length > 0 ? 'Diff Pairs' : 'Avg Z₀'}
                    </span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#38BDF8]">
                        {diffPairs.length > 0 ? diffPairs.length : `${avgZ0.toFixed(0)} Ω`}
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Alerts &amp; Pairs</span>
                    <span
                        className={`font-mono tabular-nums text-[13px] font-semibold ${
                            alertCount > 0 ? 'text-[#F59E0B]' : 'text-[#10B981]'
                        }`}
                    >
                        {alertCount}
                    </span>
                </div>
            </div>

            <Pcb3dSignalBreakdown
                mode={sigMode}
                signals={filteredSignals}
                diffPairs={diffPairs}
                crosstalkPairs={crosstalkPairs}
                selectedSignalNet={selectedSignalNet}
                onSelectSignalNet={setSignalNet}
                onSelectRef={selectRef}
            />
        </>
    );
};
