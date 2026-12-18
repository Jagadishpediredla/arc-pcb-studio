import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import {
    ALL_SIGNAL_NETS_KEY,
    type PowerThermalSimResult,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';
import { Pcb3dSelectMenu, type Pcb3dSelectOption } from './Pcb3dSelectMenu';
import { Pcb3dSignalBreakdown } from './Pcb3dSignalBreakdown';

const CARD_SHADOW = { boxShadow: '0 8px 20px rgba(0, 0, 0, 0.45)' } as const;

type SigViewMode = 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';

const VIEW_OPTIONS: ReadonlyArray<Pcb3dSelectOption<SigViewMode>> = [
    { value: 'sig_buses', label: 'Buses', icon: 'hub' },
    { value: 'sig_impedance', label: 'Impedance', icon: 'timeline' },
    { value: 'sig_crosstalk', label: 'Crosstalk', icon: 'compare_arrows' },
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

    const sigMode: SigViewMode =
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

    const categoryOptions = useMemo<ReadonlyArray<Pcb3dSelectOption<SimSignalRole>>>(
        () => [
            { value: 'all', label: 'All', icon: 'filter_list', meta: `${roleCounts.all}` },
            { value: 'comm', label: 'Comm', dotColor: '#06B6D4', meta: `${roleCounts.comm}` },
            { value: 'digital', label: 'Digital', dotColor: '#A855F7', meta: `${roleCounts.digital}` },
            { value: 'analog', label: 'Analog', dotColor: '#F59E0B', meta: `${roleCounts.analog}` },
            { value: 'connector', label: 'Conn', dotColor: '#10B981', meta: `${roleCounts.connector}` },
        ],
        [roleCounts]
    );

    const filteredSignals = useMemo(
        () => (signalFilter === 'all' ? signals : signals.filter((s) => s.role === signalFilter)),
        [signals, signalFilter]
    );

    const { avgZ0, minZ0, maxZ0 } = useMemo(() => {
        const zVals = filteredSignals.map((s) => s.z0Ohm).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (zVals.length === 0) return { avgZ0: 0, minZ0: 40, maxZ0: 100 };
        return {
            avgZ0: zVals.reduce((a, b) => a + b, 0) / zVals.length,
            minZ0: Math.min(...zVals),
            maxZ0: Math.max(...zVals),
        };
    }, [filteredSignals]);

    const singleFocused =
        selectedSignalNet && selectedSignalNet !== ALL_SIGNAL_NETS_KEY ? selectedSignalNet : null;

    if (signals.length === 0) {
        return (
            <div
                className="rounded-xl bg-[#161B24] p-4 text-center text-[11.5px] text-[#94A3B8]"
                style={CARD_SHADOW}
            >
                No routed signals
            </div>
        );
    }

    const total = Math.max(signals.length, 1);
    const barSegments = [
        { key: 'comm', label: 'Comm', count: roleCounts.comm, color: '#06B6D4' },
        { key: 'digital', label: 'Digital', count: roleCounts.digital, color: '#A855F7' },
        { key: 'analog', label: 'Analog', count: roleCounts.analog, color: '#F59E0B' },
        { key: 'connector', label: 'Conn', count: roleCounts.connector, color: '#10B981' },
    ].filter((s) => s.count > 0);

    return (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
            {/* Pinned Compact Dropdown Bar (View + Category) */}
            <div
                className="rounded-xl bg-[#161B24] p-2 flex items-center gap-1.5 shrink-0"
                style={CARD_SHADOW}
            >
                <Pcb3dSelectMenu
                    value={sigMode}
                    options={VIEW_OPTIONS}
                    onChange={(v) => setMode(v)}
                    ariaLabel="Signal view"
                    className="flex-1"
                />
                {sigMode !== 'sig_crosstalk' && (
                    <Pcb3dSelectMenu
                        value={signalFilter}
                        options={categoryOptions}
                        onChange={(v) => setSignalFilter(v)}
                        ariaLabel="Signal category"
                        className="flex-1"
                    />
                )}
            </div>

            {/* Smooth Scrollable Floating Cards */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col gap-2.5 pr-0.5 pb-2">
                {/* Compact Mini Visualization Strip */}
                <div
                    className="rounded-xl bg-[#161B24] px-3 py-2.5 flex flex-col gap-2 shrink-0"
                    style={CARD_SHADOW}
                >
                    {sigMode === 'sig_buses' ? (
                        <>
                            <div className="h-1.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-[#0F131A]">
                                {barSegments.map((seg) => (
                                    <div
                                        key={seg.key}
                                        style={{
                                            width: `${(seg.count / total) * 100}%`,
                                            backgroundColor: seg.color,
                                        }}
                                        className="h-full rounded-full"
                                    />
                                ))}
                            </div>
                            <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                {barSegments.map((seg) => (
                                    <span
                                        key={seg.key}
                                        className="flex items-center gap-1 text-[10px] text-[#94A3B8]"
                                    >
                                        <span
                                            className="w-1.5 h-1.5 rounded-full shrink-0"
                                            style={{ backgroundColor: seg.color }}
                                        />
                                        <span>{seg.label}</span>
                                        <span className="font-mono tabular-nums text-[#CBD5E1]">
                                            {seg.count}
                                        </span>
                                    </span>
                                ))}
                            </div>
                        </>
                    ) : (
                        <div className="flex items-center gap-2">
                            <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                                {sigMode === 'sig_impedance' ? `${minZ0.toFixed(0)}Ω` : 'Low'}
                            </span>
                            <div
                                className="flex-1 h-1.5 rounded-full"
                                style={{
                                    background:
                                        sigMode === 'sig_impedance'
                                            ? 'linear-gradient(90deg, #2563EB 0%, #06B6D4 40%, #F59E0B 74%, #F43F5E 100%)'
                                            : 'linear-gradient(90deg, #06B6D4 0%, #F59E0B 55%, #EF4444 100%)',
                                }}
                            />
                            <span className="font-mono tabular-nums text-[10px] text-[#E2E8F0] font-medium shrink-0">
                                {sigMode === 'sig_impedance'
                                    ? `${maxZ0.toFixed(0)}Ω · Avg ${avgZ0.toFixed(0)}Ω`
                                    : `${crosstalkPairs.length} pairs`}
                            </span>
                        </div>
                    )}
                </div>

                {/* Signal Paths / Impedance / Coupled Pairs */}
                <Pcb3dSignalBreakdown
                    mode={sigMode}
                    signals={filteredSignals}
                    diffPairs={diffPairs}
                    crosstalkPairs={crosstalkPairs}
                    selectedSignalNet={singleFocused}
                    onSelectSignalNet={setSignalNet}
                    onClearRef={() => selectRef(null)}
                />
            </div>
        </div>
    );
};
