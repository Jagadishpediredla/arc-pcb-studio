import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import {
    ALL_POWER_RAILS_KEY,
    type PowerThermalSimResult,
    type SimOverlayMode,
    type SimRailSummary,
} from './pcb3dPowerThermalTypes';
import { Pcb3dSimBreakdown } from './Pcb3dSimBreakdown';

const POWER_MODES: ReadonlyArray<{
    id: SimOverlayMode;
    label: string;
    subtitle: string;
    icon: string;
    hint: string;
}> = [
    {
        id: 'thermal',
        label: 'Thermal',
        subtitle: 'Board Heat',
        icon: 'thermostat',
        hint: 'Board surface °C & hot chips',
    },
    {
        id: 'ir_drop',
        label: 'IR Drop',
        subtitle: 'Voltage Loss',
        icon: 'bolt',
        hint: 'mV lost along power copper',
    },
    {
        id: 'current_density',
        label: 'Current',
        subtitle: 'A/mm² Load',
        icon: 'speed',
        hint: 'Copper & via current stress',
    },
    {
        id: 'flow',
        label: 'Flow',
        subtitle: 'DC Path',
        icon: 'waves',
        hint: 'DC rail current path',
    },
];

export const Pcb3dPowerPanel: React.FC<{ result: PowerThermalSimResult }> = ({ result }) => {
    const {
        mode,
        loading,
        selectedRailNet,
        loadOverrides,
        airflowMS,
        selectedRef,
        setMode,
        setRailNet,
        setLoadOverride,
        toggleAirflow,
        selectRef,
    } = useEcadStore(
        useShallow((s) => ({
            mode: s.pcbSimMode,
            loading: s.pcbSimLoading,
            selectedRailNet: s.pcbSimRailNet,
            loadOverrides: s.pcbSimLoadOverrides,
            airflowMS: s.pcbSimAirflowMS,
            selectedRef: s.selectedRef,
            setMode: s.setPcbSimMode,
            setRailNet: s.setPcbSimRailNet,
            setLoadOverride: s.setPcbSimLoadOverride,
            toggleAirflow: s.togglePcbSimAirflow,
            selectRef: s.selectRef,
        }))
    );

    const powerRails = useMemo(() => result.rails.filter((r) => !r.ground), [result]);
    const isAllRails = selectedRailNet === ALL_POWER_RAILS_KEY;
    const targetRails: SimRailSummary[] = useMemo(() => {
        if (isAllRails) return powerRails.length > 0 ? powerRails : result.rails.slice(0, 1);
        const exact =
            result.rails.find((r) => r.net === selectedRailNet) ||
            powerRails[0] ||
            result.rails[0] ||
            null;
        return exact ? [exact] : [];
    }, [result, isAllRails, powerRails, selectedRailNet]);

    const activeSingleRail = !isAllRails ? targetRails[0] ?? null : null;
    const effectiveLoad = activeSingleRail
        ? loadOverrides[activeSingleRail.net] ?? activeSingleRail.totalLoadA
        : 0;
    const activeModeMeta = POWER_MODES.find((m) => m.id === mode) ?? POWER_MODES[0]!;

    const peakTemp = result.thermal.tMaxC ?? 0;
    const minTemp = result.thermal.tMinC ?? 25;
    const tempTone =
        peakTemp >= 95 ? 'text-[#EF4444]' : peakTemp >= 75 ? 'text-[#F59E0B]' : 'text-[#10B981]';

    const maxDropMv = useMemo(() => {
        if (targetRails.length === 0) return 0;
        return Math.max(...targetRails.map((r) => r.maxDropMvHot ?? r.maxDropMv ?? 0));
    }, [targetRails]);

    const maxJAmm2 = useMemo(() => {
        if (targetRails.length === 0) return 0;
        return Math.max(...targetRails.map((r) => r.maxJAmm2 ?? 0));
    }, [targetRails]);

    const totalLossMw = useMemo(() => {
        if (targetRails.length > 0) {
            return targetRails.reduce((sum, r) => sum + (r.powerLossW ?? 0) * 1000, 0);
        }
        return result.thermal.copperW * 1000;
    }, [result, targetRails]);

    const gradientBg =
        mode === 'thermal'
            ? 'linear-gradient(90deg, #0E183E 0%, #5B21B6 28%, #DC2626 55%, #F59E0B 80%, #FEF3A0 100%)'
            : mode === 'ir_drop'
              ? 'linear-gradient(90deg, #10B981 0%, #06B6D4 36%, #F59E0B 72%, #EF4444 100%)'
              : mode === 'current_density'
                ? 'linear-gradient(90deg, #2563EB 0%, #06B6D4 40%, #F59E0B 74%, #F43F5E 100%)'
                : 'linear-gradient(90deg, #0891B2 0%, #F59E0B 55%, #EF4444 100%)';

    const scaleMin =
        mode === 'thermal'
            ? `${minTemp.toFixed(0)}°C`
            : mode === 'ir_drop'
              ? '0 mV'
              : mode === 'current_density'
                ? '0 A/mm²'
                : 'Low DC';

    const scaleMax =
        mode === 'thermal'
            ? `${peakTemp.toFixed(1)}°C`
            : mode === 'ir_drop'
              ? `${maxDropMv.toFixed(1)} mV`
              : mode === 'current_density'
                ? `${maxJAmm2.toFixed(1)} A/mm²`
                : 'Peak DC';

    const dropLoads = useMemo(() => {
        const items: Array<{ refdes: string; net: string; dropMv: number; currentA: number }> = [];
        for (const r of targetRails) {
            for (const ld of r.loads) {
                if (ld.dropMv === null) continue;
                items.push({
                    refdes: ld.refdes,
                    net: r.net,
                    dropMv: ld.dropMv,
                    currentA: ld.currentA,
                });
            }
        }
        items.sort((a, b) => b.dropMv - a.dropMv);
        return items.slice(0, 6);
    }, [targetRails]);

    const topVias = useMemo(() => {
        const items = targetRails.flatMap((r) => r.topVias.map((v) => ({ ...v, net: r.net })));
        items.sort((a, b) => b.jAMm2 - a.jAMm2);
        return items.slice(0, 6);
    }, [targetRails]);

    const flowPaths = useMemo(
        () =>
            targetRails.map((r) => ({
                net: r.net,
                voltage: r.voltage,
                totalLoadA: r.totalLoadA,
                sources: r.sourceRefs,
                loads: r.loads.slice(0, 6),
            })),
        [targetRails]
    );

    return (
        <>
            <div className="flex flex-col gap-1.5 shrink-0">
                <div className="flex items-center justify-between px-0.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                        View Mode
                    </span>
                    {loading && <span className="text-[10px] font-mono text-[#F59E0B]">Updating…</span>}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                    {POWER_MODES.map((m) => {
                        const active = mode === m.id;
                        return (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => setMode(m.id)}
                                className={`rounded-xl px-2.5 py-2 border-0 text-left flex items-center gap-2 cursor-pointer transition-colors ${
                                    active
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-[#12161F] hover:bg-[#222834] text-[#CBD5E1]'
                                }`}
                                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
                            >
                                <span
                                    className={`material-symbols-outlined text-[16px] shrink-0 ${
                                        active ? 'text-white' : 'text-[#94A3B8]'
                                    }`}
                                >
                                    {m.icon}
                                </span>
                                <div className="min-w-0 flex flex-col leading-tight">
                                    <span className="text-[11.5px] font-semibold truncate">{m.label}</span>
                                    <span
                                        className={`text-[9.5px] truncate ${
                                            active ? 'text-white/80' : 'text-[#64748B]'
                                        }`}
                                    >
                                        {m.subtitle}
                                    </span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div
                className="rounded-xl bg-[#12161F] px-3 py-2.5 flex flex-col gap-2 shrink-0"
                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
            >
                <span className="text-[11px] font-medium text-[#E2E8F0] truncate">
                    {activeModeMeta.hint}
                </span>
                <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                        {scaleMin}
                    </span>
                    <div className="flex-1 h-2 rounded-full" style={{ background: gradientBg }} />
                    <span className="font-mono tabular-nums text-[10px] text-[#E2E8F0] font-semibold shrink-0">
                        {scaleMax}
                    </span>
                </div>
            </div>

            {result.rails.length > 0 && (
                <div className="flex flex-col gap-1.5 shrink-0">
                    <div className="flex items-center justify-between px-0.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                            Power & Ground Rails
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-[#64748B]">
                            {result.rails.length}
                        </span>
                    </div>
                    <div className="flex flex-col gap-1">
                        {powerRails.length > 1 && mode !== 'thermal' && (
                            <button
                                type="button"
                                onClick={() => setRailNet(ALL_POWER_RAILS_KEY)}
                                className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                    isAllRails
                                        ? 'bg-[#222834] text-white'
                                        : 'bg-[#12161F] hover:bg-[#1E2430] text-[#CBD5E1]'
                                }`}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span
                                        className={`w-2 h-2 rounded-full shrink-0 ${
                                            isAllRails ? 'bg-[#3B82F6]' : 'bg-[#4B5563]'
                                        }`}
                                    />
                                    <span className="text-[11.5px] font-semibold truncate">All Power Rails</span>
                                </div>
                                <span className="font-mono tabular-nums text-[10.5px] text-[#94A3B8] shrink-0">
                                    {powerRails.length} rails
                                </span>
                            </button>
                        )}
                        {result.rails.map((r) => {
                            const active = !isAllRails && activeSingleRail?.net === r.net;
                            const dropVal = r.maxDropMvHot ?? r.maxDropMv ?? 0;
                            return (
                                <button
                                    key={r.net}
                                    type="button"
                                    onClick={() => setRailNet(r.net)}
                                    className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                        active
                                            ? 'bg-[#222834] text-white'
                                            : 'bg-[#12161F] hover:bg-[#1E2430] text-[#CBD5E1]'
                                    }`}
                                >
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span
                                            className={`w-2 h-2 rounded-full shrink-0 ${
                                                active
                                                    ? 'bg-[#3B82F6]'
                                                    : r.ground
                                                      ? 'bg-[#64748B]'
                                                      : 'bg-[#10B981]'
                                            }`}
                                        />
                                        <span className="font-mono text-[11.5px] font-semibold truncate">
                                            {r.net}
                                        </span>
                                        <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                                            {r.ground ? 'GND' : `${r.voltage}V`}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px] shrink-0">
                                        <span className="text-[#CBD5E1]">{r.totalLoadA.toFixed(2)}A</span>
                                        <span className="text-[#94A3B8]">{dropVal.toFixed(1)}mV</span>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            <div
                className="rounded-xl bg-[#12161F] px-3 py-2.5 flex flex-col gap-2 shrink-0"
                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
            >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                    Load & Cooling
                </span>
                {activeSingleRail && !activeSingleRail.ground && (
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[#CBD5E1] truncate">
                            {activeSingleRail.net} Load
                        </span>
                        <div className="h-7 rounded-lg bg-[#222834] px-1 flex items-center gap-1 border-0">
                            <button
                                type="button"
                                aria-label="Decrease Load"
                                onClick={() =>
                                    setLoadOverride(
                                        activeSingleRail.net,
                                        Math.max(0.1, Number((effectiveLoad - 0.25).toFixed(2)))
                                    )
                                }
                                className="w-5 h-5 rounded flex items-center justify-center border-0 bg-transparent text-[#94A3B8] hover:text-white hover:bg-[#262E3D] cursor-pointer"
                            >
                                -
                            </button>
                            <span className="font-mono tabular-nums text-[11px] font-semibold text-[#E2E8F0] min-w-[46px] text-center">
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
                                className="w-5 h-5 rounded flex items-center justify-center border-0 bg-transparent text-[#94A3B8] hover:text-white hover:bg-[#262E3D] cursor-pointer"
                            >
                                +
                            </button>
                        </div>
                    </div>
                )}
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#CBD5E1]">Airflow</span>
                    <button
                        type="button"
                        onClick={() => toggleAirflow()}
                        className="h-7 px-2.5 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] border-0 flex items-center gap-1.5 text-[11px] font-mono tabular-nums cursor-pointer transition-colors"
                    >
                        <span className="material-symbols-outlined text-[13px] text-[#38BDF8]">air</span>
                        <span>{airflowMS > 0 ? `${airflowMS} m/s` : 'Still Air'}</span>
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 shrink-0">
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Peak Temp</span>
                    <span className={`font-mono tabular-nums text-[13px] font-semibold ${tempTone}`}>
                        {peakTemp.toFixed(1)}°C
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Max Drop</span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#E2E8F0]">
                        {maxDropMv.toFixed(1)} mV
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Max Density</span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#E2E8F0]">
                        {maxJAmm2.toFixed(1)} A/mm²
                    </span>
                </div>
                <div className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#94A3B8]">Copper Loss</span>
                    <span className="font-mono tabular-nums text-[13px] font-semibold text-[#CBD5E1]">
                        {totalLossMw.toFixed(1)} mW
                    </span>
                </div>
            </div>

            <Pcb3dSimBreakdown
                mode={mode}
                result={result}
                dropLoads={dropLoads}
                topVias={topVias}
                flowPaths={flowPaths}
                selectedRef={selectedRef}
                onSelectRef={selectRef}
            />
        </>
    );
};
