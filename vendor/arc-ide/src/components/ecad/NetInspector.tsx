import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import { CircuitSchematicIcon } from '../Common/CircuitSchematicIcon';
import { InlineTooltip } from '../Common/InlineTooltip';
import { formatNetDisplayName, formatNetConnectionPath } from './ecadNetUtils';
import { netNamesMatch } from './ecadSchTypes';

export const NetInspector: React.FC = () => {
    const { netlist, project, activeTab, setActiveTab, selectedNet, selectNet, selectRef } = useEcadStore(
        useShallow((state) => ({
            netlist: state.netlist,
            project: state.project,
            activeTab: state.activeTab,
            setActiveTab: state.setActiveTab,
            selectedNet: state.selectedNet,
            selectNet: state.selectNet,
            selectRef: state.selectRef,
        }))
    );
    const [search, setSearch] = useState('');
    const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

    const nets = useMemo(() => {
        const rawList = (netlist?.nets || []).filter((n) => n.name && !n.name.startsWith('unconnected-'));
        const q = search.trim().toLowerCase();

        return rawList
            .map((net) => {
                const displayName = formatNetDisplayName(net);
                return {
                    ...net,
                    displayName,
                };
            })
            .filter((net) => {
                if (!q) return true;
                if (net.name.toLowerCase().includes(q)) return true;
                if (net.displayName.toLowerCase().includes(q)) return true;
                return (net.nodes || []).some(
                    (nd) =>
                        nd.ref_des.toLowerCase().includes(q) ||
                        `${nd.ref_des}.${nd.pin}`.toLowerCase().includes(q)
                );
            });
    }, [netlist, search]);

    const activeNetObj = useMemo(
        () => nets.find((n) => netNamesMatch(n.name, selectedNet)) || null,
        [nets, selectedNet]
    );

    useEffect(() => {
        if (!activeNetObj) return;
        const el = rowRefs.current.get(activeNetObj.name);
        if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [activeNetObj]);

    return (
        <div className="flex flex-col h-full gap-2.5">
            <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search nets or components"
                className="w-full h-8 px-3 rounded-lg bg-panel text-[12px] text-text-primary placeholder-[#64748B] outline-none"
            />

            <div className="flex-1 overflow-y-auto space-y-1">
                {nets.map((net) => {
                    const selected = netNamesMatch(net.name, selectedNet);
                    return (
                        <button
                            key={`${net.code}-${net.name}`}
                            ref={(el) => {
                                if (el) rowRefs.current.set(net.name, el);
                                else rowRefs.current.delete(net.name);
                            }}
                            type="button"
                            onClick={() => {
                                if (selected) {
                                    selectNet(null);
                                } else {
                                    selectRef(null);
                                    selectNet(net.name);
                                }
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                selected ? 'bg-[#2563EB] text-white' : 'bg-panel hover:bg-elevated text-[#E2E8F0]'
                            }`}
                        >
                            <span className="font-mono text-[12px] truncate">
                                {net.displayName}
                            </span>
                            <span
                                className={`px-2 py-0.5 rounded-md text-[11px] font-mono shrink-0 ${
                                    selected ? 'bg-[#1D4ED8] text-white' : 'bg-elevated text-[#94A3B8]'
                                }`}
                            >
                                {net.nodes.length}
                            </span>
                        </button>
                    );
                })}
            </div>

            {activeNetObj && (
                <div className="rounded-xl bg-panel p-3 space-y-2 shrink-0">
                    <div className="space-y-1">
                        <div className="text-[12px] font-semibold font-mono text-white truncate" title={activeNetObj.displayName}>
                            {activeNetObj.displayName}
                        </div>
                        {activeNetObj.nodes.length > 2 && (
                            <div className="text-[10px] font-mono text-text-secondary truncate" title={formatNetConnectionPath(activeNetObj.nodes)}>
                                {formatNetConnectionPath(activeNetObj.nodes)}
                            </div>
                        )}
                    </div>

                    <div className="flex items-center gap-1 bg-card rounded-lg p-0.5">
                        {project?.root_sch_path && (
                            <button
                                type="button"
                                onClick={() => setActiveTab('schematic')}
                                className={`flex-1 h-6 rounded-md text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                                    activeTab === 'schematic'
                                        ? 'bg-[#0284C7] text-white'
                                        : 'text-text-secondary hover:text-white'
                                }`}
                            >
                                <CircuitSchematicIcon className="w-3 h-3" />
                                <span>Sch</span>
                            </button>
                        )}
                        {project && (
                            <>
                                <InlineTooltip
                                    label={!project.pcb_path ? 'PCB not created yet' : 'View on PCB'}
                                    side="top"
                                    className="flex-1 flex"
                                >
                                    <button
                                        type="button"
                                        onClick={() => setActiveTab('pcb_2d')}
                                        className={`w-full h-6 rounded-md text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                                            activeTab === 'pcb_2d'
                                                ? 'bg-[#059669] text-white'
                                                : 'text-text-secondary hover:text-white'
                                        }`}
                                    >
                                        <span className="material-symbols-outlined text-[12px]">layers</span>
                                        <span>PCB</span>
                                    </button>
                                </InlineTooltip>
                                <InlineTooltip
                                    label={!project.pcb_path ? '3D not created yet' : 'View in 3D'}
                                    side="top"
                                    className="flex-1 flex"
                                >
                                    <button
                                        type="button"
                                        onClick={() => setActiveTab('pcb_3d')}
                                        className={`w-full h-6 rounded-md text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                                            activeTab === 'pcb_3d'
                                                ? 'bg-[#7C3AED] text-white'
                                                : 'text-text-secondary hover:text-white'
                                        }`}
                                    >
                                        <span className="material-symbols-outlined text-[12px]">view_in_ar</span>
                                        <span>3D</span>
                                    </button>
                                </InlineTooltip>
                            </>
                        )}
                    </div>

                    <div className="max-h-32 overflow-y-auto space-y-1">
                        {activeNetObj.nodes.map((node, idx) => (
                            <button
                                key={`${node.ref_des}-${node.pin}-${idx}`}
                                type="button"
                                onClick={() => selectRef(node.ref_des)}
                                className="w-full flex items-center justify-between px-2 py-1 rounded-md bg-card hover:bg-elevated text-[11px] cursor-pointer"
                            >
                                <span className="font-mono text-[#E2E8F0]">
                                    {node.ref_des} (pin {node.pin})
                                </span>
                                <span className="text-text-secondary truncate max-w-[100px]">
                                    {node.pin_function || 'pin'}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};
