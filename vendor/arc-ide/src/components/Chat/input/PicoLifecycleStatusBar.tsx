import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useEcadStore } from '../../../stores/ecadStore';
import {
    getPicoLifecycleState,
    PCB_SHORT_LABELS,
    PicoLifecycleState,
    SCHEMATIC_SHORT_LABELS,
    setPicoLifecycleManually,
} from '../../../services/agents/specialists/pico/picoLifecycleState';
import {
    PicoSubsystemMode,
    sharedPicoStageManager,
} from '../../../services/agents/specialists/pico/picoStageManager';
import { listSchematicStages } from '../../../services/agents/specialists/pico/schematic/schematicStages';
import { listPcbStages } from '../../../services/agents/specialists/pico/pcb/pcbStages';

const STATUS_DOT_COLOR: Record<PicoLifecycleState['status'], string> = {
    complete: 'bg-emerald-400',
    ready_to_advance: 'bg-emerald-400',
    in_progress: 'bg-amber-400',
    blocked: 'bg-red-400',
    idle: 'bg-slate-500',
};

const MODE_LABEL: Record<PicoSubsystemMode, string> = {
    orchestrator: 'Orchestrator',
    schematic: 'Schematic',
    pcb: 'PCB',
};

const SOURCE_LABEL: Record<PicoLifecycleState['source'], string> = {
    system: 'System',
    agent: 'Agent',
    user: 'Manual',
};

export const PicoLifecycleStatusBar: React.FC = () => {
    const [, setTick] = useState(0);
    const [expanded, setExpanded] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    const projectRoot = useEcadStore((s) => s.project?.project_root ?? null);
    const rootSchPath = useEcadStore((s) => s.project?.root_sch_path ?? null);
    const pcbPath = useEcadStore((s) => s.project?.pcb_path ?? null);
    const ercReport = useEcadStore((s) => s.ercReport);
    const drcReport = useEcadStore((s) => s.drcReport);
    const activeTab = useEcadStore((s) => s.activeTab);

    useEffect(() => {
        return sharedPicoStageManager.subscribe(() => setTick((v) => v + 1));
    }, []);

    useEffect(() => {
        if (!expanded) return;
        const onDocClick = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
                setExpanded(false);
            }
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [expanded]);

    // Read snapshot freshly on any stage manager or ECAD store update
    void projectRoot;
    void rootSchPath;
    void pcbPath;
    void ercReport;
    void drcReport;
    void activeTab;

    const lifecycle = getPicoLifecycleState();
    const schStages = listSchematicStages();
    const pcbStages = listPcbStages();

    const stageChipText =
        lifecycle.mode === 'orchestrator'
            ? 'Auto Track'
            : `S${lifecycle.stageOrder ?? 1}/5 · ${lifecycle.stageShortLabel}`;

    const handleSelectMode = (mode: PicoSubsystemMode) => {
        setPicoLifecycleManually(mode, undefined, 'user', `Switched to ${MODE_LABEL[mode]}`);
    };

    const handleSelectStage = (mode: 'schematic' | 'pcb', stageId: string) => {
        setPicoLifecycleManually(mode, stageId, 'user', `Selected ${mode} ${stageId}`);
        setExpanded(false);
    };

    return (
        <div ref={rootRef} className="w-full mb-1.5 relative z-[55]">
            <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-card hover:bg-card-hover border-0 cursor-pointer transition-colors shadow-[0_4px_12px_rgba(0,0,0,0.35)]"
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_DOT_COLOR[lifecycle.status]}`}
                    />
                    <span className="text-[11px] font-medium text-white shrink-0">
                        {MODE_LABEL[lifecycle.mode]}
                    </span>
                    <span className="text-[11px] text-slate-500 shrink-0">·</span>
                    <span className="text-[11px] text-slate-300 truncate">{stageChipText}</span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] text-slate-400">
                        {SOURCE_LABEL[lifecycle.source]}
                    </span>
                    <span className="material-symbols-outlined text-[15px] text-slate-400">
                        {expanded ? 'expand_less' : 'expand_more'}
                    </span>
                </div>
            </button>

            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="overflow-hidden mt-1.5 rounded-xl bg-panel border-0 p-3 shadow-[0_8px_24px_rgba(0,0,0,0.55)]"
                    >
                        <div className="flex items-center gap-1.5 mb-2.5">
                            {(['orchestrator', 'schematic', 'pcb'] as PicoSubsystemMode[]).map((m) => {
                                const active = lifecycle.mode === m;
                                return (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => handleSelectMode(m)}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border-0 cursor-pointer transition-colors ${
                                            active
                                                ? 'bg-elevated-hover text-text-primary'
                                                : 'bg-card text-text-secondary hover:bg-elevated hover:text-text-primary'
                                        }`}
                                    >
                                        {MODE_LABEL[m]}
                                    </button>
                                );
                            })}
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <div className="bg-card rounded-xl p-2 border-0">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 px-1">
                                    Schematic Stages
                                </div>
                                <div className="space-y-1">
                                    {schStages.map((s) => {
                                        const active =
                                            lifecycle.mode === 'schematic' && lifecycle.stageId === s.id;
                                        const stepView =
                                            lifecycle.mode === 'schematic'
                                                ? lifecycle.steps.find((st) => st.id === s.id)
                                                : undefined;
                                        return (
                                            <button
                                                key={s.id}
                                                type="button"
                                                onClick={() => handleSelectStage('schematic', s.id)}
                                                className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] border-0 cursor-pointer text-left transition-colors ${
                                                    active
                                                        ? 'bg-elevated-hover text-text-primary font-medium'
                                                        : 'bg-transparent text-slate-300 hover:bg-elevated'
                                                }`}
                                            >
                                                <span className="truncate">
                                                    {s.order}. {SCHEMATIC_SHORT_LABELS[s.id]}
                                                </span>
                                                <span
                                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                        stepView?.state === 'done'
                                                            ? 'bg-emerald-400'
                                                            : active
                                                              ? 'bg-amber-400'
                                                              : 'bg-slate-600'
                                                    }`}
                                                />
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="bg-card rounded-xl p-2 border-0">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 px-1">
                                    PCB Stages
                                </div>
                                <div className="space-y-1">
                                    {pcbStages.map((s) => {
                                        const active = lifecycle.mode === 'pcb' && lifecycle.stageId === s.id;
                                        const stepView =
                                            lifecycle.mode === 'pcb'
                                                ? lifecycle.steps.find((st) => st.id === s.id)
                                                : undefined;
                                        return (
                                            <button
                                                key={s.id}
                                                type="button"
                                                onClick={() => handleSelectStage('pcb', s.id)}
                                                className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] border-0 cursor-pointer text-left transition-colors ${
                                                    active
                                                        ? 'bg-elevated-hover text-text-primary font-medium'
                                                        : 'bg-transparent text-slate-300 hover:bg-elevated'
                                                }`}
                                            >
                                                <span className="truncate">
                                                    {s.order}. {PCB_SHORT_LABELS[s.id]}
                                                </span>
                                                <span
                                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                        stepView?.state === 'done'
                                                            ? 'bg-emerald-400'
                                                            : active
                                                              ? 'bg-amber-400'
                                                              : 'bg-slate-600'
                                                    }`}
                                                />
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};
