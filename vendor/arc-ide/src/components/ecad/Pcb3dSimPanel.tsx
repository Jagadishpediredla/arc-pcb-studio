import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import { Pcb3dPowerPanel } from './Pcb3dPowerPanel';
import { Pcb3dSignalPanel } from './Pcb3dSignalPanel';

export const Pcb3dSimPanel: React.FC = () => {
    const { domain, loading, error, result, setDomain, runSim } = useEcadStore(
        useShallow((s) => ({
            domain: s.pcbSimDomain,
            loading: s.pcbSimLoading,
            error: s.pcbSimError,
            result: s.pcbSimResult,
            setDomain: s.setPcbSimDomain,
            runSim: s.runPcbPowerThermalSim,
        }))
    );

    if (error && !result) {
        return (
            <div className="h-full flex flex-col items-center justify-center gap-3 px-3 text-center select-none">
                <span className="material-symbols-outlined text-[24px] text-[#EF4444]">error_outline</span>
                <div className="text-[11px] text-[#EF4444] break-words">{error}</div>
                <button
                    type="button"
                    onClick={() => void runSim()}
                    className="h-8 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium border-0 cursor-pointer transition-colors"
                >
                    Retry Analysis
                </button>
            </div>
        );
    }

    if (loading && !result) {
        return (
            <div className="h-full flex flex-col items-center justify-center gap-2.5 px-3 text-center select-none">
                <span className="w-5 h-5 rounded-full border-2 border-[#F59E0B]/30 border-t-[#F59E0B] animate-spin" />
                <div className="text-[12px] font-medium text-[#E2E8F0]">Analyzing Board Physics</div>
                <div className="text-[10.5px] text-[#94A3B8]">Solving power, thermal &amp; signals</div>
            </div>
        );
    }

    if (!result) {
        return (
            <div className="h-full flex flex-col items-center justify-center gap-3 px-3 text-center select-none">
                <span className="material-symbols-outlined text-[26px] text-[#F59E0B]">bolt</span>
                <div className="text-[12px] font-medium text-[#E2E8F0]">Power &amp; Signals</div>
                <button
                    type="button"
                    onClick={() => void runSim()}
                    className="h-8 px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11.5px] font-medium border-0 cursor-pointer transition-colors"
                >
                    Run Analysis
                </button>
            </div>
        );
    }

    const sigCount = result.signals?.length ?? 0;

    return (
        <div className="h-full flex flex-col gap-2.5 overflow-y-auto pr-0.5 select-none">
            <div
                className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#12161F] shrink-0"
                style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)' }}
            >
                <button
                    type="button"
                    onClick={() => setDomain('power')}
                    className={`h-8 rounded-lg border-0 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold cursor-pointer transition-colors ${
                        domain === 'power'
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-transparent hover:bg-[#222834] text-[#94A3B8]'
                    }`}
                >
                    <span className="material-symbols-outlined text-[15px]">bolt</span>
                    <span>Power</span>
                </button>
                <button
                    type="button"
                    onClick={() => setDomain('signals')}
                    className={`h-8 rounded-lg border-0 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold cursor-pointer transition-colors ${
                        domain === 'signals'
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-transparent hover:bg-[#222834] text-[#94A3B8]'
                    }`}
                >
                    <span className="material-symbols-outlined text-[15px]">hub</span>
                    <span>Signals</span>
                    {sigCount > 0 && (
                        <span
                            className={`font-mono tabular-nums text-[10px] ${
                                domain === 'signals' ? 'text-white/80' : 'text-[#64748B]'
                            }`}
                        >
                            {sigCount}
                        </span>
                    )}
                </button>
            </div>

            {domain === 'signals' ? (
                <Pcb3dSignalPanel result={result} />
            ) : (
                <Pcb3dPowerPanel result={result} />
            )}
        </div>
    );
};
