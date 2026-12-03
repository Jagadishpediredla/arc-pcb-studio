import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';

interface PcbEmptyStateCardProps {
    kind: 'pcb_2d' | 'pcb_3d';
}

export const PcbEmptyStateCard: React.FC<PcbEmptyStateCardProps> = ({ kind }) => {
    const {
        project,
        isRendering,
        autoLayoutProgress,
        pcbCopperLayersMode,
        setPcbCopperLayersMode,
        autoLayoutAndRoutePcb,
        setActiveTab,
    } = useEcadStore(
        useShallow((state) => ({
            project: state.project,
            isRendering: state.isRendering,
            autoLayoutProgress: state.autoLayoutProgress,
            pcbCopperLayersMode: state.pcbCopperLayersMode,
            setPcbCopperLayersMode: state.setPcbCopperLayersMode,
            autoLayoutAndRoutePcb: state.autoLayoutAndRoutePcb,
            setActiveTab: state.setActiveTab,
        }))
    );

    const canCreate = Boolean(project?.root_sch_path && !project?.pcb_path);
    const isRunning = Boolean(isRendering || autoLayoutProgress);

    return (
        <div className="absolute inset-0 z-20 bg-[#0E1117] flex items-center justify-center p-6 select-none overflow-hidden">
            <div
                className="rounded-xl bg-[#161B24] border-0 px-7 py-6 flex flex-col items-center gap-4 max-w-sm w-full"
                style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
            >
                <span className="material-symbols-outlined text-[32px] text-[#38BDF8]">
                    {kind === 'pcb_3d' ? 'view_in_ar' : 'layers'}
                </span>
                <div className="text-[14px] font-semibold text-white text-center">
                    {canCreate
                        ? kind === 'pcb_3d'
                            ? '3D Board Ready'
                            : 'PCB Ready'
                        : kind === 'pcb_3d'
                        ? 'No 3D Model'
                        : 'No PCB Layers'}
                </div>
                {canCreate && (
                    <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#0F131A] p-1 w-full max-w-[230px]">
                        {(['2', '4', '6', 'auto'] as const).map((opt) => {
                            const active = pcbCopperLayersMode === opt;
                            const label = opt === 'auto' ? 'Auto' : `${opt}L`;
                            return (
                                <button
                                    key={opt}
                                    type="button"
                                    disabled={isRunning}
                                    onClick={() => setPcbCopperLayersMode(opt)}
                                    className={`h-7 rounded-md border-0 text-[11px] font-medium transition-colors ${
                                        active
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1] hover:text-white cursor-pointer'
                                    }`}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                )}
                <div className="flex items-center gap-2">
                    {canCreate && (
                        <button
                            type="button"
                            disabled={isRunning}
                            onClick={() => void autoLayoutAndRoutePcb({ resyncSchematic: true, incremental: false })}
                            className="h-9 px-4 rounded-lg border-0 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                            <span className={`material-symbols-outlined text-[15px] ${isRunning ? 'animate-spin' : ''}`}>
                                {isRunning ? 'progress_activity' : 'route'}
                            </span>
                            <span>
                                {autoLayoutProgress
                                    ? `Stage ${autoLayoutProgress.stage}/${autoLayoutProgress.totalStages}`
                                    : 'Auto Create & Route'}
                            </span>
                        </button>
                    )}
                    {project?.root_sch_path && (
                        <button
                            type="button"
                            disabled={isRunning}
                            onClick={() => setActiveTab('schematic')}
                            className="h-9 px-3 rounded-lg border-0 bg-[#222834] hover:bg-[#262E3D] disabled:opacity-50 text-[#CBD5E1] hover:text-white text-[12px] font-medium cursor-pointer transition-colors"
                        >
                            Schematic
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};
