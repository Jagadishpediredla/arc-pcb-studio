import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import { mentionCircuitComponentToArc } from './ecadMentionHelper';
import { CircuitSchematicIcon } from '../Common/CircuitSchematicIcon';
import { InlineTooltip } from '../Common/InlineTooltip';

export const ComponentInspector: React.FC = () => {
    const {
        netlist,
        project,
        activeTab,
        activeSheetIndex,
        pcb2dStack3d,
        selectedRef,
        selectRef,
        selectNet,
        setActiveTab,
    } = useEcadStore(
        useShallow((state) => ({
        netlist: state.netlist,
        project: state.project,
        activeTab: state.activeTab,
        activeSheetIndex: state.activeSheetIndex,
        pcb2dStack3d: state.pcb2dStack3d,
        selectedRef: state.selectedRef,
        selectRef: state.selectRef,
        selectNet: state.selectNet,
        setActiveTab: state.setActiveTab,
        }))
    );
    const [search, setSearch] = useState('');
    const [sideFilter, setSideFilter] = useState<'all' | 'top' | 'bottom'>('all');
    const [detailTab, setDetailTab] = useState<'connected' | 'pins'>('connected');
    const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

    useEffect(() => {
        if (!selectedRef) return;
        const el = rowRefs.current.get(selectedRef.toUpperCase());
        el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, [selectedRef]);

    const footprintMap = useMemo(() => {
        const map = new Map<string, { side: 'top' | 'bottom'; layer: string; x: number; y: number }>();
        for (const fp of project?.pcb_footprints || []) {
            map.set(fp.reference.toUpperCase(), {
                side: fp.side === 'bottom' ? 'bottom' : 'top',
                layer: fp.layer,
                x: fp.x,
                y: fp.y,
            });
        }
        return map;
    }, [project]);

    const symbolSheetMap = useMemo(() => {
        const map = new Map<string, { sheetIndex: number; sheetName: string; x: number; y: number }>();
        for (const sym of project?.sch_symbols || []) {
            const key = sym.reference.toUpperCase();
            if (!map.has(key)) {
                map.set(key, {
                    sheetIndex: sym.sheet_index,
                    sheetName: sym.sheet_name.replace(/\.kicad_sch$/i, ''),
                    x: sym.x,
                    y: sym.y,
                });
            }
        }
        return map;
    }, [project]);

    const components = useMemo(() => {
        // Combine netlist components with any PCB-only footprints so all parts are inspectable
        const baseList = [...(netlist?.components || [])];
        const seen = new Set(baseList.map((c) => c.reference.toUpperCase()));
        for (const fp of project?.pcb_footprints || []) {
            const upper = fp.reference.toUpperCase();
            if (!seen.has(upper)) {
                seen.add(upper);
                baseList.push({
                    reference: fp.reference,
                    value: fp.value,
                    footprint: fp.layer,
                    lib_id: '',
                    sheet_path: '/',
                    pins: [],
                });
            }
        }

        const q = search.trim().toLowerCase();
        return baseList.filter((c) => {
            const side = footprintMap.get(c.reference.toUpperCase())?.side || 'top';
            if (sideFilter !== 'all' && side !== sideFilter) return false;
            if (!q) return true;
            return (
                c.reference.toLowerCase().includes(q) ||
                c.value.toLowerCase().includes(q) ||
                c.footprint.toLowerCase().includes(q)
            );
        });
    }, [netlist, project, search, sideFilter, footprintMap]);

    const activeComponent = useMemo(
        () =>
            components.find(
                (c) => c.reference.toUpperCase() === (selectedRef?.toUpperCase() || '')
            ) || null,
        [components, selectedRef]
    );

    const interconnectedComponents = useMemo(() => {
        if (!activeComponent || !netlist?.nets) return [];
        const upperRef = activeComponent.reference.toUpperCase();

        const connectedNets = new Set<string>();
        for (const pin of activeComponent.pins) {
            if (pin.net_name && !pin.net_name.startsWith('unconnected-')) {
                connectedNets.add(pin.net_name);
            }
        }
        for (const net of netlist.nets) {
            if (!net.name || net.name.startsWith('unconnected-')) continue;
            if (net.nodes.some((nd) => nd.ref_des.toUpperCase() === upperRef)) {
                connectedNets.add(net.name);
            }
        }

        if (connectedNets.size === 0) return [];

        const compMap = new Map<string, { refDes: string; value?: string; sharedNets: Set<string> }>();

        for (const net of netlist.nets) {
            if (!connectedNets.has(net.name)) continue;
            for (const node of net.nodes) {
                const nodeUpper = node.ref_des.toUpperCase();
                if (nodeUpper === upperRef) continue;

                const existing = compMap.get(nodeUpper);
                if (existing) {
                    existing.sharedNets.add(net.name);
                } else {
                    const compObj = components.find((c) => c.reference.toUpperCase() === nodeUpper);
                    compMap.set(nodeUpper, {
                        refDes: node.ref_des,
                        value: compObj?.value,
                        sharedNets: new Set([net.name]),
                    });
                }
            }
        }

        return Array.from(compMap.values())
            .map((c) => ({
                refDes: c.refDes,
                value: c.value,
                sharedNets: Array.from(c.sharedNets),
            }))
            .sort((a, b) => b.sharedNets.length - a.sharedNets.length || a.refDes.localeCompare(b.refDes));
    }, [activeComponent, netlist, components]);

    const hasBottomParts = useMemo(() => {
        for (const fp of footprintMap.values()) {
            if (fp.side === 'bottom') return true;
        }
        return false;
    }, [footprintMap]);

    const totalSheets = project?.sheets?.length || 1;

    const handleMentionComponent = (e: React.MouseEvent, comp: (typeof components)[number]) => {
        e.stopPropagation();
        mentionCircuitComponentToArc({
            reference: comp.reference,
            value: comp.value,
            footprint: comp.footprint,
            libId: comp.lib_id,
            pins: comp.pins,
            project,
            netlist,
            activeTab,
            activeSheetIndex,
            pcb2dStack3d,
        });
    };

    return (
        <div className="flex flex-col h-full gap-2">
            <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search components"
                className="w-full h-8 px-3 rounded-lg bg-panel text-[12px] text-text-primary placeholder-[#64748B] outline-none"
            />

            {activeTab !== 'schematic' && hasBottomParts && (
                <div className="flex items-center gap-1 bg-panel rounded-lg p-0.5 shrink-0">
                    {(['all', 'top', 'bottom'] as const).map((mode) => (
                        <button
                            key={mode}
                            type="button"
                            onClick={() => setSideFilter(mode)}
                            className={`flex-1 h-6 rounded-md text-[10px] font-medium uppercase tracking-wide cursor-pointer transition-colors ${
                                sideFilter === mode
                                    ? 'bg-[#2563EB] text-white'
                                    : 'text-text-secondary hover:text-white'
                            }`}
                        >
                            {mode === 'all' ? 'All Sides' : mode === 'top' ? 'Top' : 'Bottom'}
                        </button>
                    ))}
                </div>
            )}

            <div className="flex-1 overflow-y-auto space-y-1 pr-0.5">
                {components.map((comp) => {
                    const upper = comp.reference.toUpperCase();
                    const selected = upper === (selectedRef?.toUpperCase() || '');
                    const side = footprintMap.get(upper)?.side;
                    const sheetMeta = symbolSheetMap.get(upper);

                    return (
                        <div
                            key={comp.reference}
                            ref={(el) => {
                                if (el) rowRefs.current.set(upper, el);
                                else rowRefs.current.delete(upper);
                            }}
                            role="button"
                            tabIndex={0}
                            onClick={() => { if (selected) { selectRef(null); } else { selectNet(null); selectRef(comp.reference); } }}
                            onKeyDown={(e) => {
                                if (e.nativeEvent?.isComposing || (e as any).isComposing || (e as any).keyCode === 229) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    if (selected) { selectRef(null); } else { selectNet(null); selectRef(comp.reference); }
                                }
                            }}
                            className={`group w-full text-left px-2.5 py-2 rounded-lg cursor-pointer transition-colors flex items-center justify-between gap-2 ${
                                selected
                                    ? 'bg-[#2563EB] text-white'
                                    : 'bg-panel hover:bg-elevated text-text-primary'
                            }`}
                        >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                                {side && activeTab !== 'schematic' && (
                                    <span
                                        className={`material-symbols-outlined text-[13px] shrink-0 ${
                                            selected
                                                ? 'text-white'
                                                : side === 'bottom'
                                                ? 'text-[#FBBF24]'
                                                : 'text-[#38BDF8]'
                                        }`}
                                    >
                                        {side === 'bottom' ? 'arrow_downward' : 'arrow_upward'}
                                    </span>
                                )}
                                <span className="font-mono text-[12px] font-semibold shrink-0">
                                    {comp.reference}
                                </span>
                                {comp.value && (
                                    <span
                                        className={`text-[12px] truncate ${
                                            selected ? 'text-white/90' : 'text-text-secondary'
                                        }`}
                                    >
                                        {comp.value}
                                    </span>
                                )}
                                {activeTab === 'schematic' && totalSheets > 1 && sheetMeta && (
                                    <span
                                        className={`text-[10px] font-mono shrink-0 ${
                                            selected ? 'text-white/80' : 'text-text-secondary'
                                        }`}
                                    >
                                        P{sheetMeta.sheetIndex + 1}
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={(e) => handleMentionComponent(e, comp)}
                                aria-label={`Mention ${comp.reference} to Arc`}
                                className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-opacity cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 ${
                                    selected
                                        ? 'bg-white/20 hover:bg-white/30 text-white opacity-100'
                                        : 'bg-elevated hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[13px]">alternate_email</span>
                            </button>
                        </div>
                    );
                })}
            </div>

            {activeComponent && (
                <div className="rounded-xl bg-panel p-3 space-y-2 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                        <div className="text-[12px] font-semibold text-white truncate">
                            {activeComponent.reference} · {activeComponent.value}
                        </div>
                        {footprintMap.get(activeComponent.reference.toUpperCase()) && (
                            <span className="text-[10px] font-mono text-text-secondary uppercase shrink-0">
                                {footprintMap.get(activeComponent.reference.toUpperCase())?.side === 'bottom'
                                    ? 'Bottom (B.Cu)'
                                    : 'Top (F.Cu)'}
                            </span>
                        )}
                    </div>

                    {/* Direct tab navigation pills: Sch, PCB, 3D */}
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

                    {/* Section Switcher: Connected vs Pins */}
                    <div className="flex items-center gap-1 bg-card rounded-lg p-0.5">
                        <button
                            type="button"
                            onClick={() => setDetailTab('connected')}
                            className={`flex-1 h-5 rounded-md text-[10px] font-medium cursor-pointer transition-colors ${
                                detailTab === 'connected'
                                    ? 'bg-[#2563EB] text-white'
                                    : 'text-text-secondary hover:text-white'
                            }`}
                        >
                            Connected ({interconnectedComponents.length})
                        </button>
                        <button
                            type="button"
                            onClick={() => setDetailTab('pins')}
                            className={`flex-1 h-5 rounded-md text-[10px] font-medium cursor-pointer transition-colors ${
                                detailTab === 'pins'
                                    ? 'bg-[#2563EB] text-white'
                                    : 'text-text-secondary hover:text-white'
                            }`}
                        >
                            Pins ({activeComponent.pins.length})
                        </button>
                    </div>

                    {detailTab === 'connected' ? (
                        <div className="max-h-36 overflow-y-auto space-y-1">
                            {interconnectedComponents.length === 0 ? (
                                <div className="text-[11px] text-text-secondary px-2 py-1 italic">
                                    No interconnected parts
                                </div>
                            ) : (
                                interconnectedComponents.map((item) => (
                                    <button
                                        key={item.refDes}
                                        type="button"
                                        onClick={() => { selectNet(null); selectRef(item.refDes); }}
                                        className="w-full flex items-center justify-between px-2 py-1 rounded-md bg-card hover:bg-elevated text-[11px] cursor-pointer transition-colors"
                                    >
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="font-mono font-semibold text-[#E2E8F0]">
                                                {item.refDes}
                                            </span>
                                            {item.value && (
                                                <span className="text-text-secondary truncate max-w-[80px]">
                                                    {item.value}
                                                </span>
                                            )}
                                        </div>
                                        <span className="font-mono text-[10px] text-[#38BDF8] truncate max-w-[90px] shrink-0">
                                            {item.sharedNets[0]}
                                            {item.sharedNets.length > 1 && ` +${item.sharedNets.length - 1}`}
                                        </span>
                                    </button>
                                ))
                            )}
                        </div>
                    ) : (
                        <div className="max-h-36 overflow-y-auto space-y-1">
                            {activeComponent.pins.length === 0 ? (
                                <div className="text-[11px] text-text-secondary px-2 py-1 italic">
                                    No pins detected
                                </div>
                            ) : (
                                activeComponent.pins.map((pin) => (
                                    <button
                                        key={`${pin.pin_num}-${pin.pin_name}`}
                                        type="button"
                                        onClick={() => { if (pin.net_name) { selectRef(null); selectNet(pin.net_name); } }}
                                        className="w-full flex items-center justify-between px-2 py-1 rounded-md bg-card hover:bg-elevated text-[11px] cursor-pointer"
                                    >
                                        <span className="font-mono text-text-secondary">
                                            {pin.pin_num} ({pin.pin_name || 'pin'})
                                        </span>
                                        <span className="font-mono text-[#3B82F6] truncate max-w-[110px]">
                                            {pin.net_name || 'NC'}
                                        </span>
                                    </button>
                                ))
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};
