import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import {
    ALL_POWER_RAILS_KEY,
    type PowerThermalSimResult,
    type SimRailSummary,
} from './pcb3dPowerThermalTypes';
import { Pcb3dSelectMenu, type Pcb3dSelectOption } from './Pcb3dSelectMenu';
import { Pcb3dSimBreakdown } from './Pcb3dSimBreakdown';

const CARD_SHADOW = { boxShadow: '0 8px 20px rgba(0, 0, 0, 0.45)' } as const;

type PowerViewMode = 'thermal' | 'ir_drop' | 'current_density' | 'flow';

const POWER_VIEW_OPTIONS: ReadonlyArray<Pcb3dSelectOption<PowerViewMode>> = [
    { value: 'thermal', label: 'Thermal', icon: 'thermostat' },
    { value: 'ir_drop', label: 'IR Drop', icon: 'bolt' },
    { value: 'current_density', label: 'Current', icon: 'speed' },
    { value: 'flow', label: 'Flow', icon: 'waves' },
];

export const Pcb3dPowerPanel: React.FC<{ result: PowerThermalSimResult }> = ({ result }) => {
    const {
        rawMode,
        selectedRailNet,
        airflow,
        loadOverrides,
        selectedRef,
        setMode,
        setRailNet,
        setAirflow,
        setLoadOverride,
        selectRef,
    } = useEcadStore(
        useShallow((s) => ({
            rawMode: s.pcbSimMode,
            selectedRailNet: s.pcbSimRailNet,
            airflow: s.pcbSimAirflow,
            loadOverrides: s.pcbSimLoadOverrides,
            selectedRef: s.selectedRef,
            setMode: s.setPcbSimMode,
            setRailNet: s.setPcbSimRailNet,
            setAirflow: s.setPcbSimAirflow,
            setLoadOverride: s.setPcbSimLoadOverride,
            selectRef: s.selectRef,
        }))
    );

    const mode: PowerViewMode =
        rawMode === 'ir_drop' || rawMode === 'current_density' || rawMode === 'flow'
            ? rawMode
            : 'thermal';

    const powerRails = useMemo(() => result.rails.filter((r) => !r.ground), [result.rails]);
    const isAllRails =
        mode !== 'thermal' && selectedRailNet === ALL_POWER_RAILS_KEY && powerRails.length > 0;

    const activeSingleRail: SimRailSummary | null = useMemo(() => {
        if (isAllRails) return null;
        if (selectedRailNet && selectedRailNet !== ALL_POWER_RAILS_KEY) {
            const m = result.rails.find((r) => r.net === selectedRailNet);
            if (m) return m;
        }
        return powerRails[0] || result.rails[0] || null;
    }, [isAllRails, selectedRailNet, result.rails, powerRails]);

    const activeRails: SimRailSummary[] = useMemo(() => {
        if (isAllRails) return powerRails;
        return activeSingleRail ? [activeSingleRail] : [];
    }, [isAllRails, powerRails, activeSingleRail]);

    const railOptions = useMemo<ReadonlyArray<Pcb3dSelectOption<string>>>(() => {
        const opts: Pcb3dSelectOption<string>[] = [];
        if (powerRails.length > 1 && mode !== 'thermal') {
            opts.push({
                value: ALL_POWER_RAILS_KEY,
                label: 'All Rails',
                icon: 'layers',
                meta: `${powerRails.length}`,
            });
        }
        for (const r of result.rails) {
            opts.push({
                value: r.net,
                label: r.net,
                icon: r.ground ? 'south' : 'bolt',
                meta: `${(r.totalLoadA ?? 0).toFixed(1)}A`,
            });
        }
        return opts;
    }, [powerRails.length, mode, result.rails]);

    const selectedRailValue = isAllRails
        ? ALL_POWER_RAILS_KEY
        : activeSingleRail?.net ?? result.rails[0]?.net ?? ALL_POWER_RAILS_KEY;

    const maxDropMv = useMemo(
        () =>
            activeRails.reduce(
                (mx, r) => Math.max(mx, r.maxDropMvHot ?? r.maxDropMv ?? 0),
                0
            ),
        [activeRails]
    );
    const maxJ = useMemo(
        () => activeRails.reduce((mx, r) => Math.max(mx, r.maxJAmm2 ?? 0), 0),
        [activeRails]
    );
    const totalLoadA = useMemo(
        () => activeRails.reduce((s, r) => s + r.totalLoadA, 0),
        [activeRails]
    );

    const dropLoads = useMemo(
        () =>
            activeRails
                .flatMap((r) =>
                    r.loads
                        .filter((l) => typeof l.dropMv === 'number')
                        .map((l) => ({
                            refdes: l.refdes,
                            net: r.net,
                            dropMv: l.dropMv ?? 0,
                            currentA: l.currentA ?? 0,
                        }))
                )
                .sort((a, b) => b.dropMv - a.dropMv),
        [activeRails]
    );

    const topVias = useMemo(
        () =>
            activeRails
                .flatMap((r) => r.topVias.map((v) => ({ ...v, net: r.net })))
                .sort((a, b) => (b.jAMm2 ?? 0) - (a.jAMm2 ?? 0)),
        [activeRails]
    );

    const flowPaths = useMemo(
        () =>
            activeRails.map((r) => ({
                net: r.net,
                voltage: r.voltage,
                totalLoadA: r.totalLoadA ?? 0,
                sources: r.sourceRefs ?? [],
                loads: r.loads ?? [],
            })),
        [activeRails]
    );

    const effectiveLoad = activeSingleRail
        ? loadOverrides[activeSingleRail.net] ?? activeSingleRail.totalLoadA
        : 0;

    const scaleBg =
        mode === 'thermal'
            ? 'linear-gradient(90deg, #1E1B4B 0%, #7C3AED 30%, #EC4899 58%, #F97316 82%, #FEF08A 100%)'
            : mode === 'ir_drop'
              ? 'linear-gradient(90deg, #10B981 0%, #FACC15 50%, #EF4444 100%)'
              : mode === 'current_density'
                ? 'linear-gradient(90deg, #2563EB 0%, #06B6D4 40%, #F59E0B 74%, #F43F5E 100%)'
                : 'linear-gradient(90deg, #06B6D4 0%, #F59E0B 55%, #EF4444 100%)';

    const scaleLeft =
        mode === 'thermal'
            ? `${(result.thermal?.tMinC ?? result.ambientC ?? 25).toFixed(0)}°C`
            : mode === 'ir_drop'
              ? '0 mV'
              : mode === 'current_density'
                ? '0 A/mm²'
                : 'Low';

    const scaleRight =
        mode === 'thermal'
            ? `${(result.thermal?.tMaxC ?? result.ambientC ?? 25).toFixed(1)}°C`
            : mode === 'ir_drop'
              ? `${maxDropMv.toFixed(1)} mV`
              : mode === 'current_density'
                ? `${maxJ.toFixed(1)} A/mm²`
                : `${totalLoadA.toFixed(2)} A`;

    return (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
            {/* Pinned Compact Dropdown Bar (View + Rail) */}
            <div
                className="rounded-xl bg-[#161B24] p-2 flex items-center gap-1.5 shrink-0"
                style={CARD_SHADOW}
            >
                <Pcb3dSelectMenu
                    value={mode}
                    options={POWER_VIEW_OPTIONS}
                    onChange={(v) => setMode(v)}
                    ariaLabel="Power view"
                    className="flex-1"
                />
                {railOptions.length > 0 && (
                    <Pcb3dSelectMenu
                        value={selectedRailValue}
                        options={railOptions}
                        onChange={(v) => setRailNet(v)}
                        ariaLabel="Power rail"
                        className="flex-1"
                    />
                )}
            </div>

            {/* Smooth Scrollable Floating Cards */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col gap-2.5 pr-0.5 pb-2">
                {/* Compact Scale + Quick Controls */}
                <div
                    className="rounded-xl bg-[#161B24] px-3 py-2.5 flex flex-col gap-2.5 shrink-0"
                    style={CARD_SHADOW}
                >
                    <div className="flex items-center gap-2">
                        <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                            {scaleLeft}
                        </span>
                        <div className="flex-1 h-1.5 rounded-full" style={{ background: scaleBg }} />
                        <span className="font-mono tabular-nums text-[10.5px] font-semibold text-[#F8FAFC] shrink-0">
                            {scaleRight}
                        </span>
                    </div>

                    {(mode === 'thermal' || (activeSingleRail && !activeSingleRail.ground)) && (
                    <div className="flex items-center justify-between gap-2">
                        {mode === 'thermal' ? (
                            <>
                                <span className="text-[11px] text-[#94A3B8]">Cooling</span>
                                <button
                                    type="button"
                                    onClick={() => setAirflow(airflow === 'still' ? 'fan' : 'still')}
                                    className="h-7 px-2.5 rounded-lg border-0 bg-[#222834] hover:bg-[#2A3342] text-[#E2E8F0] flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition-colors"
                                >
                                    <span className="material-symbols-outlined text-[14px] text-[#38BDF8]">
                                        {airflow === 'fan' ? 'mode_fan' : 'air'}
                                    </span>
                                    <span>{airflow === 'fan' ? 'Fan' : 'Still'}</span>
                                </button>
                            </>
                        ) : activeSingleRail && !activeSingleRail.ground ? (
                            <>
                                <span className="text-[11px] text-[#94A3B8]">Load</span>
                                <div className="h-7 rounded-lg bg-[#222834] px-1 flex items-center gap-1">
                                    <button
                                        type="button"
                                        aria-label="Decrease Load"
                                        onClick={() =>
                                            setLoadOverride(
                                                activeSingleRail.net,
                                                Math.max(0.1, Number((effectiveLoad - 0.25).toFixed(2)))
                                            )
                                        }
                                        className="w-5 h-5 rounded flex items-center justify-center border-0 bg-transparent text-[#94A3B8] hover:text-white hover:bg-[#2A3342] cursor-pointer"
                                    >
                                        -
                                    </button>
                                    <span className="font-mono tabular-nums text-[11px] font-semibold text-white min-w-[44px] text-center">
                                        {effectiveLoad.toFixed(2)}A
                                    </span>
                                    <button
                                        type="button"
                                        aria-label="Increase Load"
                                        onClick={() =>
                                            setLoadOverride(
                                                activeSingleRail.net,
                                                Math.min(15, Number((effectiveLoad + 0.25).toFixed(2)))
                                            )
                                        }
                                        className="w-5 h-5 rounded flex items-center justify-center border-0 bg-transparent text-[#94A3B8] hover:text-white hover:bg-[#2A3342] cursor-pointer"
                                    >
                                        +
                                    </button>
                                </div>
                            </>
                        ) : null}
                    </div>
                    )}
                </div>

                {/* Mode-Specific Breakdown */}
                <Pcb3dSimBreakdown
                    mode={mode}
                    result={result}
                    dropLoads={dropLoads}
                    topVias={topVias}
                    flowPaths={flowPaths}
                    selectedRef={selectedRef}
                    onSelectRef={selectRef}
                />
            </div>
        </div>
    );
};
