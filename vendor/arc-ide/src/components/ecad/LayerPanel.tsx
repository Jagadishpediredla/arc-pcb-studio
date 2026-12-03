import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import { InlineTooltip } from '../Common/InlineTooltip';

const LAYER_COLORS: Record<string, string> = {
    'F.Cu': '#EF4444',
    'B.Cu': '#3B82F6',
    'F.SilkS': '#06B6D4',
    'F.Silkscreen': '#06B6D4',
    'B.SilkS': '#A855F7',
    'B.Silkscreen': '#A855F7',
    'F.Mask': '#8B5CF6',
    'B.Mask': '#14B8A6',
    'Edge.Cuts': '#F59E0B',
    'F.Courtyard': '#94A3B8',
    'F.Fab': '#CBD5E1',
};

export const LayerPanel: React.FC = () => {
    const {
        project,
        layerVisibility,
        toggleLayerVisibility,
        applyLayerPreset,
        setLayerPanelOpen,
    } = useEcadStore(
        useShallow((state) => ({
        project: state.project,
        layerVisibility: state.layerVisibility,
        toggleLayerVisibility: state.toggleLayerVisibility,
        applyLayerPreset: state.applyLayerPreset,
        setLayerPanelOpen: state.setLayerPanelOpen,
        }))
    );

    const layers = project?.pcb_layers || [];
    if (layers.length === 0) return null;

    const selectedCount = layers.filter((l) => Boolean(layerVisibility[l.canonical_name])).length;
    const allSelected = layers.length > 0 && selectedCount === layers.length;
    const isDefaultPreset = !allSelected && layers.every(
        (l) => Boolean(layerVisibility[l.canonical_name]) === Boolean(l.visible_default)
    );

    return (
        <div
            className="w-52 shrink-0 bg-card p-3 flex flex-col gap-2.5 overflow-hidden select-none"
            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)' }}
        >
            <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-white tracking-[-0.2px]">Layers</span>
                    <span className="text-[12px] text-text-secondary font-mono">{selectedCount}</span>
                </div>
                <InlineTooltip label="Hide Layers" side="right">
                    <button
                        type="button"
                        onClick={() => setLayerPanelOpen(false)}
                        className="w-7 h-7 rounded-lg bg-elevated hover:bg-[#252C3A] flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[15px]">chevron_left</span>
                    </button>
                </InlineTooltip>
            </div>

            <div className="grid grid-cols-5 gap-1 bg-panel rounded-lg p-1 shrink-0">
                {([
                    { id: 'default', label: 'Std', active: isDefaultPreset },
                    { id: 'top', label: 'Top', active: false },
                    { id: 'bottom', label: 'Bot', active: false },
                    { id: 'fab', label: 'Fab', active: false },
                    { id: 'all', label: 'All', active: allSelected },
                ] as const).map((preset) => (
                    <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyLayerPreset(preset.id)}
                        className={`py-1 rounded-md text-[10.5px] font-medium cursor-pointer border-0 transition-colors ${
                            preset.active
                                ? 'bg-[#2563EB] text-white'
                                : 'text-text-secondary hover:text-text-primary hover:bg-elevated'
                        }`}
                    >
                        {preset.label}
                    </button>
                ))}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
                {layers.map((layer) => {
                    const active = Boolean(layerVisibility[layer.canonical_name]);
                    const dotColor = LAYER_COLORS[layer.canonical_name] || '#64748B';
                    return (
                        <button
                            key={`${layer.id}-${layer.canonical_name}`}
                            type="button"
                            onClick={() => {
                                toggleLayerVisibility(layer.canonical_name);
                            }}
                            className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[12px] cursor-pointer transition-colors ${
                                active
                                    ? 'bg-elevated text-text-primary'
                                    : 'bg-panel text-text-secondary hover:text-text-secondary'
                            }`}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: dotColor, opacity: active ? 1 : 0.35 }}
                                />
                                <span className="truncate font-mono">{layer.canonical_name}</span>
                            </div>
                            <span className="material-symbols-outlined text-[14px]">
                                {active ? 'visibility' : 'visibility_off'}
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
};
