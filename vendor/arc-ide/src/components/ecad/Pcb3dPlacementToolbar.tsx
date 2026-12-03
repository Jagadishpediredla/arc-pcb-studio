import React, { useEffect, useRef, useState } from 'react';
import { CircuitSchematicIcon } from '../Common/CircuitSchematicIcon';
import { InlineTooltip } from '../Common/InlineTooltip';
import { Pcb3dPlacementModeControl } from './Pcb3dPlacementModeControl';
import { useEcadStore } from '../../stores/ecadStore';
import {
    PCB3D_GRID_OPTIONS,
    type Pcb3dAlignmentMode,
    type Pcb3dGridStepMm,
    type Pcb3dLockSide,
} from './pcb3dPlacementEngine';
import type {
    PcbCopperLayersMode,
    PcbLayerCongestionWarning,
    PcbPlacementDensityMode,
    PcbPlacementSideMode,
} from '../../stores/ecad/ecadTypes';

export interface Pcb3dSelectedComponentSummary {
    reference: string;
    value: string;
    footprint?: string;
    side: 'top' | 'bottom';
}

export interface Pcb3dPlacementToolbarProps {
    canEditPlacement: boolean;
    lockSide: Pcb3dLockSide;
    showGrid: boolean;
    onToggleGrid: () => void;
    gridStepMm: Pcb3dGridStepMm;
    onChangeGridStepMm: (step: Pcb3dGridStepMm) => void;
    selectedRefs: readonly string[];
    selectedComponentInfo: Pcb3dSelectedComponentSummary | null;
    selectedNetDisplay: string | null;
    dimOthers: boolean;
    onToggleDimOthers: () => void;
    onClearSelection: () => void;
    canViewSchematic: boolean;
    onViewSchematic: () => void;
    canViewPcb: boolean;
    onViewPcb: () => void;
    onMentionInArc?: () => void;
    collisionCount: number;
    placementDirty: boolean;
    isRoutingDeferred: boolean;
    copperDrcReport?: import('../../stores/ecad/ecadTypes').PcbCopperIntegrityReport | null;
    isCheckingCopperDrc?: boolean;
    onFixCopperShorts?: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    currentVersionTag?: string | null;
    currentVersionDateLabel?: string | null;
    undoTargetTag?: string | null;
    redoTargetTag?: string | null;
    isGitPanelOpen?: boolean;
    onToggleGitPanel?: () => void;
    hasEdgeFlushSelection?: boolean;
    isAutoArranging?: boolean;
    onRotateSelected: (deltaDeg: number) => void;
    onFlipSelected: () => void;
    onSnapFlushToEdge: () => void;
    placementSideMode: PcbPlacementSideMode;
    placementDensityMode: PcbPlacementDensityMode;
    copperLayersMode: PcbCopperLayersMode;
    onChangePlacementSideMode: (mode: PcbPlacementSideMode) => void;
    onChangePlacementDensityMode: (mode: PcbPlacementDensityMode) => void;
    onChangeCopperLayersMode: (mode: PcbCopperLayersMode) => void;
    layerWarning?: PcbLayerCongestionWarning | null;
    onUpgradeToFourLayers?: () => void;
    onDismissLayerWarning?: () => void;
    onAutoArrange?: () => void;
    onApplyPlacementMode?: () => void;
    onAlignSelected: (mode: Pcb3dAlignmentMode) => void;
    onClearMultiSelection: () => void;
    onRouteNow: () => void;
}

const ALIGN_BUTTONS: ReadonlyArray<{
    mode: Pcb3dAlignmentMode;
    icon: string;
    tooltip: string;
}> = [
    { mode: 'left', icon: 'align_horizontal_left', tooltip: 'Align Left' },
    { mode: 'center_x', icon: 'align_horizontal_center', tooltip: 'Align Center X' },
    { mode: 'right', icon: 'align_horizontal_right', tooltip: 'Align Right' },
    { mode: 'top', icon: 'align_vertical_top', tooltip: 'Align Top' },
    { mode: 'center_y', icon: 'align_vertical_center', tooltip: 'Align Center Y' },
    { mode: 'bottom', icon: 'align_vertical_bottom', tooltip: 'Align Bottom' },
    { mode: 'distribute_x', icon: 'horizontal_distribute', tooltip: 'Distribute Horizontally' },
    { mode: 'distribute_y', icon: 'vertical_distribute', tooltip: 'Distribute Vertically' },
    { mode: 'match_rot', icon: 'sync', tooltip: 'Match Rotation' },
];

export const Pcb3dPlacementToolbar: React.FC<Pcb3dPlacementToolbarProps> = ({
    canEditPlacement,
    lockSide,
    showGrid,
    onToggleGrid,
    gridStepMm,
    onChangeGridStepMm,
    selectedRefs,
    selectedComponentInfo,
    selectedNetDisplay,
    dimOthers,
    onToggleDimOthers,
    onClearSelection,
    canViewSchematic,
    onViewSchematic,
    canViewPcb,
    onViewPcb,
    onMentionInArc,
    collisionCount,
    placementDirty,
    isRoutingDeferred,
    copperDrcReport,
    isCheckingCopperDrc,
    onFixCopperShorts,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    currentVersionTag,
    currentVersionDateLabel,
    undoTargetTag,
    redoTargetTag,
    isGitPanelOpen,
    onToggleGitPanel,
    hasEdgeFlushSelection,
    isAutoArranging,
    onRotateSelected,
    onFlipSelected,
    onSnapFlushToEdge,
    placementSideMode,
    placementDensityMode,
    copperLayersMode,
    onChangePlacementSideMode,
    onChangePlacementDensityMode,
    onChangeCopperLayersMode,
    layerWarning,
    onUpgradeToFourLayers,
    onDismissLayerWarning,
    onAutoArrange,
    onApplyPlacementMode,
    onAlignSelected,
    onClearMultiSelection,
    onRouteNow,
}) => {
    const [gridMenuOpen, setGridMenuOpen] = useState(false);
    const [customGridInput, setCustomGridInput] = useState(() => String(gridStepMm));
    const gridMenuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        setCustomGridInput(String(gridStepMm));
    }, [gridStepMm]);

    useEffect(() => {
        if (!gridMenuOpen) return;
        const onDocDown = (ev: MouseEvent) => {
            if (gridMenuRef.current && !gridMenuRef.current.contains(ev.target as Node)) {
                setGridMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocDown);
        return () => document.removeEventListener('mousedown', onDocDown);
    }, [gridMenuOpen]);

    const applyCustomGrid = () => {
        const parsed = Number.parseFloat(customGridInput);
        if (!Number.isFinite(parsed) || parsed < 0.01 || parsed > 5.0) return;
        const rounded = Math.round(parsed * 1000) / 1000;
        onChangeGridStepMm(rounded);
        setGridMenuOpen(false);
    };

    const hasTransformSelection = canEditPlacement && selectedRefs.length > 0;
    const hasMultiSelection = canEditPlacement && selectedRefs.length >= 2;
    const hasEntitySelection = Boolean(selectedComponentInfo || selectedNetDisplay);
    const hasCrossViewActions = Boolean(
        hasEntitySelection && (canViewSchematic || canViewPcb || (selectedComponentInfo && onMentionInArc))
    );
    const isAutoLayoutRunning = useEcadStore((s) => Boolean(s.autoLayoutProgress));
    const showRightCard = hasEntitySelection || hasTransformSelection;
    void lockSide;

    const stopCanvasBubble = (e: React.MouseEvent) => {
        e.stopPropagation();
    };

    return (
        <>
            {/* Top-Left Placement Utility Bar: Undo, Redo, Grid, Mode & Smart Arrange + Status */}
            {canEditPlacement && (
                <div
                    onMouseDown={stopCanvasBubble}
                    onDoubleClick={stopCanvasBubble}
                    className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-1.5 pointer-events-none select-none max-w-[58%]"
                >
                    <div
                        className="h-9 rounded-xl bg-[#161B24] px-1.5 flex items-center gap-1 text-[11px] text-[#E2E8F0] pointer-events-auto"
                        style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                    >
                        <InlineTooltip
                            label={
                                currentVersionDateLabel
                                    ? `Undo${undoTargetTag ? ` to ${undoTargetTag}` : ''} (Ctrl+Z) · Present: ${currentVersionDateLabel}`
                                    : 'Undo (Ctrl+Z)'
                            }
                            side="bottom"
                        >
                            <button
                                type="button"
                                disabled={!canUndo}
                                onClick={onUndo}
                                aria-label="Undo"
                                className={`w-7 h-7 rounded-lg flex items-center justify-center border-0 transition-colors ${
                                    canUndo
                                        ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                        : 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">undo</span>
                            </button>
                        </InlineTooltip>
                        {onToggleGitPanel && (
                            <InlineTooltip
                                label={
                                    currentVersionDateLabel
                                        ? `Version History · Present: ${currentVersionDateLabel}`
                                        : 'Version History'
                                }
                                side="bottom"
                            >
                                <button
                                    type="button"
                                    onClick={onToggleGitPanel}
                                    aria-label="Version History"
                                    className={`h-7 px-2 rounded-lg flex items-center gap-1 border-0 transition-colors cursor-pointer ${
                                        isGitPanelOpen
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[14px]">history</span>
                                    <span className="text-[10px] font-mono font-semibold">
                                        {currentVersionTag || 'v1'}
                                    </span>
                                </button>
                            </InlineTooltip>
                        )}
                        <InlineTooltip
                            label={
                                currentVersionDateLabel
                                    ? `Redo${redoTargetTag ? ` to ${redoTargetTag}` : ''} (Ctrl+Y) · Present: ${currentVersionDateLabel}`
                                    : 'Redo (Ctrl+Y)'
                            }
                            side="bottom"
                        >
                            <button
                                type="button"
                                disabled={!canRedo}
                                onClick={onRedo}
                                aria-label="Redo"
                                className={`w-7 h-7 rounded-lg flex items-center justify-center border-0 transition-colors ${
                                    canRedo
                                        ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                        : 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">redo</span>
                            </button>
                        </InlineTooltip>
                        <div ref={gridMenuRef} className="relative flex items-center gap-0.5">
                            <InlineTooltip
                                label={showGrid ? `Hide Grid (${gridStepMm} mm Snap)` : `Show Grid (${gridStepMm} mm Snap)`}
                                side="bottom"
                            >
                                <button
                                    type="button"
                                    onClick={onToggleGrid}
                                    aria-label="Toggle Grid"
                                    className={`w-7 h-7 rounded-l-lg flex items-center justify-center border-0 transition-colors cursor-pointer ${
                                        showGrid
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-[#222834] hover:bg-[#262E3D] text-[#94A3B8] hover:text-white'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px]">grid_4x4</span>
                                </button>
                            </InlineTooltip>
                            <InlineTooltip label={`Grid Step: ${gridStepMm} mm`} side="bottom">
                                <button
                                    type="button"
                                    onClick={() => setGridMenuOpen((v) => !v)}
                                    aria-label="Grid Step Options"
                                    className="h-7 px-1 rounded-r-lg flex items-center gap-0.5 border-0 bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white text-[11px] font-mono font-semibold transition-colors cursor-pointer"
                                >
                                    <span>{gridStepMm}</span>
                                    <span className="material-symbols-outlined text-[13px]">keyboard_arrow_down</span>
                                </button>
                            </InlineTooltip>
                            {gridMenuOpen && (
                                <div className="absolute top-9 left-0 z-50 w-44 p-2 rounded-xl bg-[#161B24] shadow-[0_12px_32px_rgba(0,0,0,0.55)] border-0 flex flex-col gap-1">
                                    <div className="px-1.5 py-0.5 text-[11px] font-semibold text-[#94A3B8] tracking-tight">
                                        Grid Snap (mm)
                                    </div>
                                    <div className="grid grid-cols-2 gap-1">
                                        {PCB3D_GRID_OPTIONS.map((opt) => {
                                            const active = Math.abs(opt.value - gridStepMm) < 1e-4;
                                            return (
                                                <button
                                                    key={opt.value}
                                                    type="button"
                                                    onClick={() => {
                                                        onChangeGridStepMm(opt.value);
                                                        setGridMenuOpen(false);
                                                    }}
                                                    className={`px-2 py-1 rounded-lg border-0 text-[11px] font-mono font-semibold text-left transition-colors cursor-pointer ${
                                                        active
                                                            ? 'bg-[#2563EB] text-white'
                                                            : 'bg-[#1E2430] hover:bg-[#262E3D] text-[#E2E8F0]'
                                                    }`}
                                                >
                                                    {opt.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="mt-1 pt-1.5 flex items-center gap-1">
                                        <input
                                            type="number"
                                            min={0.01}
                                            max={5.0}
                                            step={0.005}
                                            value={customGridInput}
                                            onChange={(e) => setCustomGridInput(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') applyCustomGrid();
                                            }}
                                            aria-label="Custom grid step mm"
                                            className="w-full px-2 py-1 rounded-lg border-0 bg-[#12151D] text-[11px] font-mono text-white outline-none"
                                        />
                                        <button
                                            type="button"
                                            onClick={applyCustomGrid}
                                            className="px-2 py-1 rounded-lg border-0 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                                        >
                                            Set
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                        <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />
                        <Pcb3dPlacementModeControl
                            sideMode={placementSideMode}
                            densityMode={placementDensityMode}
                            copperLayersMode={copperLayersMode}
                            onChangeSideMode={onChangePlacementSideMode}
                            onChangeDensityMode={onChangePlacementDensityMode}
                            onChangeCopperLayersMode={onChangeCopperLayersMode}
                            onApplyArrange={onApplyPlacementMode ?? onAutoArrange ?? (() => {})}
                            disabled={Boolean(isAutoArranging || isRoutingDeferred)}
                            hasMultiSelection={hasMultiSelection}
                            popoverAlign="left"
                        />
                    </div>

                    {collisionCount > 0 && (
                        <div
                            className="h-9 rounded-xl bg-[#161B24] px-2.5 flex items-center gap-1.5 text-[11px] text-[#F87171] font-medium pointer-events-auto"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                        >
                            <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                            <span>Overlap ({collisionCount})</span>
                        </div>
                    )}

                    {layerWarning && onUpgradeToFourLayers && (
                        <div
                            className="h-9 rounded-xl bg-[#161B24] px-2.5 flex items-center gap-2 text-[11px] text-[#E2E8F0] font-medium pointer-events-auto"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                        >
                            <span className="w-2 h-2 rounded-full bg-[#F59E0B] shrink-0" />
                            <span className="whitespace-nowrap">2L Congested</span>
                            <button
                                type="button"
                                onClick={onUpgradeToFourLayers}
                                className="h-6 px-2 rounded-lg border-0 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors"
                            >
                                Switch to 4L
                            </button>
                            {onDismissLayerWarning && (
                                <button
                                    type="button"
                                    onClick={onDismissLayerWarning}
                                    aria-label="Dismiss layer warning"
                                    className="w-5 h-5 rounded-md border-0 bg-transparent hover:bg-[#222834] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer"
                                >
                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Top-Right Unified Selection, Transform & Cross-View Card */}
            {(showRightCard || hasMultiSelection) && (
                <div
                    onMouseDown={stopCanvasBubble}
                    onDoubleClick={stopCanvasBubble}
                    className={`absolute ${isAutoLayoutRunning ? 'top-[68px]' : 'top-3'} right-3 z-20 flex flex-col items-end gap-1.5 pointer-events-none select-none max-w-[68%] transition-[top] duration-150`}
                >
                    {showRightCard && (
                        <div
                            className="h-9 rounded-xl bg-[#161B24] px-1.5 flex items-center gap-1 text-[11px] text-[#E2E8F0] pointer-events-auto"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                        >
                            {hasEntitySelection && (
                                <>
                                    <InlineTooltip
                                        label={dimOthers ? 'Spotlight On' : 'Spotlight'}
                                        side="bottom"
                                    >
                                        <button
                                            type="button"
                                            onClick={onToggleDimOthers}
                                            aria-label="Spotlight"
                                            className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors border-0 ${
                                                dimOthers
                                                    ? 'bg-[#2563EB] text-white'
                                                    : 'bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white'
                                            }`}
                                        >
                                            <span className="material-symbols-outlined text-[14px]">flare</span>
                                        </button>
                                    </InlineTooltip>

                                    {selectedComponentInfo && (
                                        <div className="flex items-center gap-1.5 px-1">
                                            <span className="w-2 h-2 rounded-full bg-[#0EA5E9] shrink-0" />
                                            <span className="font-mono font-semibold text-white whitespace-nowrap">
                                                {selectedComponentInfo.reference}
                                            </span>
                                            {selectedComponentInfo.value && (
                                                <span className="text-[#CBD5E1] max-w-[120px] truncate">
                                                    {selectedComponentInfo.value}
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {!selectedComponentInfo && selectedNetDisplay && (
                                        <span className="font-mono text-[#34D399] font-semibold px-1 whitespace-nowrap">
                                            {selectedNetDisplay}
                                        </span>
                                    )}

                                    <InlineTooltip label="Clear selection" side="bottom">
                                        <button
                                            type="button"
                                            onClick={onClearSelection}
                                            aria-label="Clear selection"
                                            className="w-6 h-6 rounded-lg bg-[#222834] hover:bg-[#EF4444] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0"
                                        >
                                            <span className="material-symbols-outlined text-[13px]">close</span>
                                        </button>
                                    </InlineTooltip>
                                </>
                            )}

                            {hasEntitySelection && hasTransformSelection && (
                                <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />
                            )}

                            {hasTransformSelection && (
                                <>
                                    <InlineTooltip label="Rotate -90° (Shift + R)" side="bottom">
                                        <button
                                            type="button"
                                            onClick={() => onRotateSelected(-90)}
                                            aria-label="Rotate -90°"
                                            className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                rotate_90_degrees_cw
                                            </span>
                                        </button>
                                    </InlineTooltip>
                                    <InlineTooltip label="Rotate +90° (R)" side="bottom">
                                        <button
                                            type="button"
                                            onClick={() => onRotateSelected(90)}
                                            aria-label="Rotate +90°"
                                            className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                rotate_90_degrees_ccw
                                            </span>
                                        </button>
                                    </InlineTooltip>
                                    <InlineTooltip label="Flip Top / Bottom Layer (F)" side="bottom">
                                        <button
                                            type="button"
                                            onClick={onFlipSelected}
                                            aria-label="Flip Layer"
                                            className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                flip
                                            </span>
                                        </button>
                                    </InlineTooltip>
                                    {hasEdgeFlushSelection && (
                                        <InlineTooltip label="Align Body Flush to Board Edge 0.0mm (E)" side="bottom">
                                            <button
                                                type="button"
                                                onClick={onSnapFlushToEdge}
                                                aria-label="Align Flush to Edge"
                                                className="w-7 h-7 rounded-lg bg-[#1E3A5F] hover:bg-[#2563EB] text-[#93C5FD] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">
                                                    vertical_align_top
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                    )}
                                </>
                            )}

                            {hasCrossViewActions && (
                                <>
                                    <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />
                                    {canViewSchematic && (
                                        <InlineTooltip label="View on Schematic" side="bottom">
                                            <button
                                                type="button"
                                                aria-label={`View ${selectedComponentInfo?.reference || selectedNetDisplay} on Schematic`}
                                                onClick={onViewSchematic}
                                                className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                            >
                                                <CircuitSchematicIcon className="w-4 h-4 text-[#38BDF8]" />
                                            </button>
                                        </InlineTooltip>
                                    )}
                                    {canViewPcb && (
                                        <InlineTooltip label="View on PCB" side="bottom">
                                            <button
                                                type="button"
                                                aria-label={`View ${selectedComponentInfo?.reference || selectedNetDisplay} on PCB`}
                                                onClick={onViewPcb}
                                                className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                            >
                                                <span className="material-symbols-outlined text-[15px] text-[#10B981]">
                                                    layers
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                    )}
                                    {selectedComponentInfo && onMentionInArc && (
                                        <InlineTooltip label="Mention in Arc" side="bottom">
                                            <button
                                                type="button"
                                                aria-label={`Mention ${selectedComponentInfo.reference} to Arc`}
                                                onClick={onMentionInArc}
                                                className="w-7 h-7 rounded-lg bg-[#7C3AED] hover:bg-[#6D28D9] text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">
                                                    alternate_email
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                    )}
                                </>
                            )}
                        </div>
                    )}

                    {hasMultiSelection && (
                        <div
                            className="h-9 rounded-xl bg-[#161B24] px-2 flex items-center gap-1 text-[11px] text-[#E2E8F0] pointer-events-auto"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                        >
                            <span className="text-[10.5px] font-medium text-[#38BDF8] px-1.5 whitespace-nowrap">
                                {selectedRefs.length} Selected
                            </span>
                            {ALIGN_BUTTONS.map((btn) => (
                                <InlineTooltip key={btn.mode} label={btn.tooltip} side="bottom">
                                    <button
                                        type="button"
                                        onClick={() => onAlignSelected(btn.mode)}
                                        className="w-6 h-6 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">
                                            {btn.icon}
                                        </span>
                                    </button>
                                </InlineTooltip>
                            ))}
                            <InlineTooltip label="Clear Multi-Selection (Esc)" side="bottom">
                                <button
                                    type="button"
                                    onClick={onClearMultiSelection}
                                    className="w-6 h-6 rounded-lg bg-[#222834] hover:bg-[#EF4444] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors ml-0.5"
                                >
                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                </button>
                            </InlineTooltip>
                        </div>
                    )}
                </div>
            )}
        </>
    );
};
