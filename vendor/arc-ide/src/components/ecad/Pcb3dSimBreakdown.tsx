import React from 'react';
import type {
    PowerThermalSimResult,
    SimOverlayMode,
    SimLoadPoint,
    SimViaHotspot,
} from './pcb3dPowerThermalTypes';

export interface DropLoadItem {
    refdes: string;
    net: string;
    dropMv: number;
    currentA: number;
}

export interface TopViaItem extends SimViaHotspot {
    net: string;
}

export interface FlowPathItem {
    net: string;
    voltage: number;
    totalLoadA: number;
    sources: string[];
    loads: SimLoadPoint[];
}

interface Pcb3dSimBreakdownProps {
    mode: SimOverlayMode;
    result: PowerThermalSimResult;
    dropLoads: DropLoadItem[];
    topVias: TopViaItem[];
    flowPaths: FlowPathItem[];
    selectedRef: string | null;
    onSelectRef: (refdes: string) => void;
}

export const Pcb3dSimBreakdown: React.FC<Pcb3dSimBreakdownProps> = ({
    mode,
    result,
    dropLoads,
    topVias,
    flowPaths,
    selectedRef,
    onSelectRef,
}) => {
    if (mode === 'thermal' && result.thermal.parts.length > 0) {
        return (
            <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                <div className="flex items-center justify-between px-0.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                        Hot Components
                    </span>
                    <span className="font-mono tabular-nums text-[10px] text-[#64748B]">
                        {result.thermal.partsW.toFixed(2)}W total
                    </span>
                </div>
                <div className="flex flex-col gap-1">
                    {result.thermal.parts.slice(0, 6).map((p) => {
                        const selected = selectedRef?.toUpperCase() === p.refdes.toUpperCase();
                        const statusColor =
                            p.status === 'over'
                                ? 'text-[#EF4444]'
                                : p.status === 'near'
                                  ? 'text-[#F59E0B]'
                                  : 'text-[#10B981]';
                        return (
                            <button
                                key={p.refdes}
                                type="button"
                                onClick={() => onSelectRef(p.refdes)}
                                className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                    selected
                                        ? 'bg-[#222834] text-white'
                                        : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                                }`}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono text-[11.5px] font-semibold shrink-0">
                                        {p.refdes}
                                    </span>
                                    <span className="text-[10.5px] text-[#94A3B8] truncate">
                                        {p.value}
                                    </span>
                                </div>
                                <span className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${statusColor}`}>
                                    {p.tjC.toFixed(1)}°C
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }

    if (mode === 'ir_drop' && dropLoads.length > 0) {
        return (
            <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                    Load Voltage Drops
                </span>
                <div className="flex flex-col gap-1">
                    {dropLoads.map((ld) => {
                        const selected = selectedRef?.toUpperCase() === ld.refdes.toUpperCase();
                        return (
                            <button
                                key={`${ld.net}-${ld.refdes}`}
                                type="button"
                                onClick={() => onSelectRef(ld.refdes)}
                                className={`w-full rounded-xl px-2.5 py-2 border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                    selected
                                        ? 'bg-[#222834] text-white'
                                        : 'bg-[#12161F] hover:bg-[#1E2430] text-[#E2E8F0]'
                                }`}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono text-[11.5px] font-semibold shrink-0">
                                        {ld.refdes}
                                    </span>
                                    <span className="font-mono text-[10px] text-[#94A3B8] truncate">
                                        {ld.net}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px] shrink-0">
                                    <span className="text-[#94A3B8]">{ld.currentA.toFixed(2)}A</span>
                                    <span className="font-semibold text-[#F59E0B]">
                                        -{ld.dropMv.toFixed(1)}mV
                                    </span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }

    if (mode === 'current_density' && topVias.length > 0) {
        return (
            <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                    Top Current Vias
                </span>
                <div className="flex flex-col gap-1">
                    {topVias.map((via, idx) => (
                        <div
                            key={`${via.net}-${via.at[0]}-${via.at[1]}-${idx}`}
                            className="rounded-xl bg-[#12161F] px-2.5 py-2 flex items-center justify-between gap-2"
                        >
                            <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                    className={`w-2 h-2 rounded-full shrink-0 ${
                                        via.overCapacity ? 'bg-[#EF4444]' : 'bg-[#06B6D4]'
                                    }`}
                                />
                                <span className="font-mono text-[10.5px] text-[#E2E8F0] truncate">
                                    {via.fromLayer} → {via.toLayer}
                                </span>
                            </div>
                            <div className="flex items-center gap-2 font-mono tabular-nums text-[10px] shrink-0">
                                <span className="text-[#94A3B8]">{via.currentA.toFixed(2)}A</span>
                                <span
                                    className={`font-semibold ${
                                        via.overCapacity ? 'text-[#EF4444]' : 'text-[#38BDF8]'
                                    }`}
                                >
                                    {via.jAMm2.toFixed(1)} A/mm²
                                </span>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    if (mode === 'flow' && flowPaths.length > 0) {
        return (
            <div className="flex flex-col gap-1.5 shrink-0 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                    Source → Loads
                </span>
                <div className="flex flex-col gap-1.5">
                    {flowPaths.map((fp) => (
                        <div
                            key={fp.net}
                            className="rounded-xl bg-[#12161F] px-2.5 py-2 flex flex-col gap-1.5"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-mono text-[11px] font-semibold text-[#E2E8F0]">
                                    {fp.net}
                                </span>
                                <span className="font-mono tabular-nums text-[10px] text-[#94A3B8]">
                                    {fp.sources.length > 0 ? fp.sources.join(', ') : 'Source'} → {fp.loads.length} loads
                                </span>
                            </div>
                            {fp.loads.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                    {fp.loads.map((ld) => {
                                        const selected = selectedRef?.toUpperCase() === ld.refdes.toUpperCase();
                                        return (
                                            <button
                                                key={ld.refdes}
                                                type="button"
                                                onClick={() => onSelectRef(ld.refdes)}
                                                className={`h-6 px-2 rounded-md font-mono text-[10px] border-0 cursor-pointer transition-colors ${
                                                    selected
                                                        ? 'bg-[#2563EB] text-white'
                                                        : 'bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1]'
                                                }`}
                                            >
                                                {ld.refdes} · {ld.currentA.toFixed(2)}A
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    return null;
};
