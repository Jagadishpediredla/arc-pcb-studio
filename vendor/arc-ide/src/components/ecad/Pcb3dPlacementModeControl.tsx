import React, { useEffect, useRef, useState } from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
import type {
    PcbCopperLayersMode,
    PcbPlacementDensityMode,
    PcbPlacementSideMode,
} from '../../stores/ecad/ecadTypes';

export interface Pcb3dPlacementModeControlProps {
    sideMode: PcbPlacementSideMode;
    densityMode: PcbPlacementDensityMode;
    copperLayersMode?: PcbCopperLayersMode;
    onChangeSideMode: (mode: PcbPlacementSideMode) => void;
    onChangeDensityMode: (mode: PcbPlacementDensityMode) => void;
    onChangeCopperLayersMode?: (mode: PcbCopperLayersMode) => void;
    onApplyArrange: () => void;
    disabled?: boolean;
    hasMultiSelection?: boolean;
    popoverAlign?: 'left' | 'right';
    actionLabel?: string;
}

const SIDE_OPTIONS: ReadonlyArray<{
    id: PcbPlacementSideMode;
    label: string;
    shortLabel: string;
    icon: string;
}> = [
    { id: 'top_only', label: 'Top Only', shortLabel: 'Top', icon: 'flip_to_front' },
    { id: 'double_sided', label: 'Top + Bottom', shortLabel: 'Dual', icon: 'layers' },
];

const DENSITY_OPTIONS: ReadonlyArray<{
    id: PcbPlacementDensityMode;
    label: string;
}> = [
    { id: 'compact', label: 'Compact' },
    { id: 'balanced', label: 'Balanced' },
    { id: 'relaxed', label: 'Relaxed' },
];

const COPPER_LAYER_OPTIONS: ReadonlyArray<{
    id: PcbCopperLayersMode;
    label: string;
}> = [
    { id: '2', label: '2L' },
    { id: '4', label: '4L' },
    { id: '6', label: '6L' },
    { id: 'auto', label: 'Auto' },
];

export const Pcb3dPlacementModeControl: React.FC<Pcb3dPlacementModeControlProps> = ({
    sideMode,
    densityMode,
    copperLayersMode = '2',
    onChangeSideMode,
    onChangeDensityMode,
    onChangeCopperLayersMode,
    onApplyArrange,
    disabled = false,
    hasMultiSelection = false,
    popoverAlign = 'left',
    actionLabel,
}) => {
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const handleMouseDown = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleMouseDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleMouseDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [open]);

    const sideShort = SIDE_OPTIONS.find((opt) => opt.id === sideMode)?.shortLabel ?? 'Top';
    const densityLabel = DENSITY_OPTIONS.find((opt) => opt.id === densityMode)?.label ?? 'Balanced';
    const layerShort = COPPER_LAYER_OPTIONS.find((opt) => opt.id === copperLayersMode)?.label ?? '2L';

    const handleApply = () => {
        if (disabled) return;
        setOpen(false);
        onApplyArrange();
    };

    return (
        <div ref={containerRef} className="relative flex items-center shrink-0">
            <InlineTooltip label="Placement Mode" side="bottom">
                <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setOpen((prev) => !prev)}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    aria-label="Placement Mode"
                    className={`h-7 px-2 rounded-lg border-0 flex items-center gap-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                        disabled
                            ? 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                            : open
                              ? 'bg-[#262E3D] text-white cursor-pointer'
                              : 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                    }`}
                >
                    <span className="material-symbols-outlined text-[14px] text-[#94A3B8]">
                        tune
                    </span>
                    <span>
                        {layerShort} · {sideShort} · {densityLabel}
                    </span>
                    <span
                        className={`material-symbols-outlined text-[13px] text-[#94A3B8] transition-transform ${
                            open ? 'rotate-180' : ''
                        }`}
                    >
                        expand_more
                    </span>
                </button>
            </InlineTooltip>

            {open && (
                <div
                    role="dialog"
                    aria-label="Placement Configuration"
                    className={`absolute ${
                        popoverAlign === 'right' ? 'right-0' : 'left-0'
                    } top-10 z-50 w-[236px] rounded-xl bg-[#161B24] p-3 flex flex-col gap-3 border-0 select-none`}
                    style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.65)' }}
                >
                    <div className="flex flex-col gap-1.5">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[#94A3B8]">
                            Component Sides
                        </span>
                        <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0F131A] p-1">
                            {SIDE_OPTIONS.map((opt) => {
                                const active = sideMode === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => onChangeSideMode(opt.id)}
                                        className={`h-7 px-2 rounded-md border-0 flex items-center justify-center gap-1 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                                            active
                                                ? 'bg-[#2563EB] text-white'
                                                : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1] hover:text-white'
                                        }`}
                                    >
                                        <span className="material-symbols-outlined text-[13px]">
                                            {opt.icon}
                                        </span>
                                        <span>{opt.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {onChangeCopperLayersMode && (
                        <div className="flex flex-col gap-1.5">
                            <span className="text-[10px] uppercase tracking-wider font-semibold text-[#94A3B8]">
                                Copper Layers
                            </span>
                            <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#0F131A] p-1">
                                {COPPER_LAYER_OPTIONS.map((opt) => {
                                    const active = copperLayersMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => onChangeCopperLayersMode(opt.id)}
                                            className={`h-7 px-1.5 rounded-md border-0 flex items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                                                active
                                                    ? 'bg-[#2563EB] text-white'
                                                    : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1] hover:text-white'
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[#94A3B8]">
                            Density
                        </span>
                        <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#0F131A] p-1">
                            {DENSITY_OPTIONS.map((opt) => {
                                const active = densityMode === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => onChangeDensityMode(opt.id)}
                                        className={`h-7 px-1.5 rounded-md border-0 flex items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                                            active
                                                ? 'bg-[#2563EB] text-white'
                                                : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1] hover:text-white'
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <button
                        type="button"
                        disabled={disabled}
                        onClick={handleApply}
                        className={`h-8 w-full rounded-lg border-0 flex items-center justify-center gap-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                            disabled
                                ? 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                                : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">
                            auto_fix_high
                        </span>
                        <span>{actionLabel ?? (hasMultiSelection ? 'Arrange Selected' : 'Apply & Route')}</span>
                    </button>
                </div>
            )}
        </div>
    );
};
