import React from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
import type { Pcb3dAlignmentMode } from './pcb3dPlacementEngine';

export interface Pcb3dFloatingComponentInfo {
    reference: string;
    value: string;
    side: 'top' | 'bottom';
}

export interface Pcb3dFloatingComponentBarProps {
    containerRef: React.RefObject<HTMLDivElement | null>;
    selectedRefs: readonly string[];
    selectedComponentInfo: Pcb3dFloatingComponentInfo | null;
    canEditPlacement: boolean;
    isMoveModeActive: boolean;
    hasEdgeFlushSelection: boolean;
    placementDirty: boolean;
    isRoutingDeferred: boolean;
    isAutoArranging: boolean;
    dimOthers: boolean;
    canViewSchematic: boolean;
    canViewPcb: boolean;
    onEnterMoveMode: () => void;
    onRotateSelected: (deltaDeg: number) => void;
    onFlipSelected: () => void;
    onSnapFlushToEdge: () => void;
    onAlignSelected: (mode: Pcb3dAlignmentMode) => void;
    onAutoArrange: () => void;
    onRouteNow: () => void;
    onToggleDimOthers: () => void;
    onViewSchematic: () => void;
    onViewPcb: () => void;
    onMentionInArc?: () => void;
    onClearSelection: () => void;
}

const QUICK_ALIGN_MODES: ReadonlyArray<{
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
];

export const Pcb3dFloatingComponentBar: React.FC<Pcb3dFloatingComponentBarProps> = ({
    containerRef,
    selectedRefs,
    selectedComponentInfo,
    canEditPlacement,
    isMoveModeActive,
    hasEdgeFlushSelection,
    placementDirty,
    isRoutingDeferred,
    isAutoArranging,
    dimOthers,
    canViewSchematic,
    canViewPcb,
    onEnterMoveMode,
    onRotateSelected,
    onFlipSelected,
    onSnapFlushToEdge,
    onAlignSelected,
    onAutoArrange,
    onRouteNow,
    onToggleDimOthers,
    onViewSchematic,
    onViewPcb,
    onMentionInArc,
    onClearSelection,
}) => {
    const isMulti = selectedRefs.length >= 2;
    if (!isMulti && !selectedComponentInfo) return null;

    const stopCanvas = (e: React.SyntheticEvent) => {
        e.stopPropagation();
    };

    const btnBase =
        'w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0';

    return (
        <div
            ref={containerRef}
            onPointerDown={stopCanvas}
            onPointerUp={stopCanvas}
            onClick={stopCanvas}
            onDoubleClick={stopCanvas}
            onWheel={stopCanvas}
            className="absolute top-0 left-0 z-30 will-change-transform transition-opacity duration-150"
            style={{
                opacity: 0,
                pointerEvents: 'none',
                transform: 'translate3d(-9999px, -9999px, 0)',
            }}
        >
            <div
                className="h-9 rounded-xl bg-[#161B24] px-1.5 flex items-center gap-1 text-[11px] text-white select-none"
                style={{ boxShadow: '0 12px 32px rgba(0, 0, 0, 0.68)' }}
            >
                {/* Clean Component / Multi-Select Identity Chip */}
                {isMulti ? (
                    <div className="flex items-center gap-1.5 px-1.5">
                        <span className="w-2 h-2 rounded-full bg-[#38BDF8] shrink-0" />
                        <span className="font-mono font-semibold text-white whitespace-nowrap">
                            {selectedRefs.length} parts
                        </span>
                    </div>
                ) : (
                    selectedComponentInfo && (
                        <div className="flex items-center gap-1.5 px-1.5">
                            <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                    selectedComponentInfo.side === 'bottom' ? 'bg-[#F59E0B]' : 'bg-[#38BDF8]'
                                }`}
                            />
                            <span className="font-mono font-semibold text-white whitespace-nowrap">
                                {selectedComponentInfo.reference}
                            </span>
                            {selectedComponentInfo.value && (
                                <span className="text-[#94A3B8] max-w-[96px] truncate">
                                    {selectedComponentInfo.value}
                                </span>
                            )}
                        </div>
                    )
                )}

                {canEditPlacement && (
                    <>
                        <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />

                        {/* Move in 3D (enters direct component drag mode) */}
                        <InlineTooltip
                            label={isMoveModeActive ? 'Drag part to move (Active)' : 'Move in 3D'}
                            side="top"
                        >
                            <button
                                type="button"
                                onClick={onEnterMoveMode}
                                aria-label="Move in 3D"
                                className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0 ${
                                    isMoveModeActive
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">open_with</span>
                            </button>
                        </InlineTooltip>

                        {/* Rotate -90 / +90 */}
                        <InlineTooltip label="Rotate -90° (Shift + R)" side="top">
                            <button
                                type="button"
                                onClick={() => onRotateSelected(-90)}
                                aria-label="Rotate -90°"
                                className={btnBase}
                            >
                                <span className="material-symbols-outlined text-[15px]">
                                    rotate_90_degrees_ccw
                                </span>
                            </button>
                        </InlineTooltip>
                        <InlineTooltip label="Rotate +90° (R)" side="top">
                            <button
                                type="button"
                                onClick={() => onRotateSelected(90)}
                                aria-label="Rotate +90°"
                                className={btnBase}
                            >
                                <span className="material-symbols-outlined text-[15px]">
                                    rotate_90_degrees_cw
                                </span>
                            </button>
                        </InlineTooltip>

                        {/* Flip Top / Bottom Layer */}
                        <InlineTooltip label="Flip Top / Bottom (F)" side="top">
                            <button
                                type="button"
                                onClick={onFlipSelected}
                                aria-label="Flip Top or Bottom"
                                className={btnBase}
                            >
                                <span className="material-symbols-outlined text-[15px]">flip</span>
                            </button>
                        </InlineTooltip>

                        {/* Edge Connector Flush Snap */}
                        {hasEdgeFlushSelection && (
                            <InlineTooltip label="Snap Flush to Board Edge" side="top">
                                <button
                                    type="button"
                                    onClick={onSnapFlushToEdge}
                                    aria-label="Snap Flush to Board Edge"
                                    className={btnBase}
                                >
                                    <span className="material-symbols-outlined text-[15px]">
                                        border_outer
                                    </span>
                                </button>
                            </InlineTooltip>
                        )}

                        {/* Multi-select Figma Alignment & Auto-Arrange */}
                        {isMulti && (
                            <>
                                <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />
                                {QUICK_ALIGN_MODES.map((item) => (
                                    <InlineTooltip key={item.mode} label={item.tooltip} side="top">
                                        <button
                                            type="button"
                                            onClick={() => onAlignSelected(item.mode)}
                                            aria-label={item.tooltip}
                                            className={btnBase}
                                        >
                                            <span className="material-symbols-outlined text-[14px]">
                                                {item.icon}
                                            </span>
                                        </button>
                                    </InlineTooltip>
                                ))}
                                {selectedRefs.length >= 3 && (
                                    <>
                                        <InlineTooltip label="Distribute Horizontally" side="top">
                                            <button
                                                type="button"
                                                onClick={() => onAlignSelected('distribute_x')}
                                                aria-label="Distribute Horizontally"
                                                className={btnBase}
                                            >
                                                <span className="material-symbols-outlined text-[14px]">
                                                    horizontal_distribute
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                        <InlineTooltip label="Distribute Vertically" side="top">
                                            <button
                                                type="button"
                                                onClick={() => onAlignSelected('distribute_y')}
                                                aria-label="Distribute Vertically"
                                                className={btnBase}
                                            >
                                                <span className="material-symbols-outlined text-[14px]">
                                                    vertical_distribute
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                    </>
                                )}
                                <InlineTooltip label="Match Rotation" side="top">
                                    <button
                                        type="button"
                                        onClick={() => onAlignSelected('match_rot')}
                                        aria-label="Match Rotation"
                                        className={btnBase}
                                    >
                                        <span className="material-symbols-outlined text-[14px]">sync</span>
                                    </button>
                                </InlineTooltip>
                                <InlineTooltip label="Auto-Arrange Selected" side="top">
                                    <button
                                        type="button"
                                        disabled={isAutoArranging}
                                        onClick={onAutoArrange}
                                        aria-label="Auto-Arrange Selected"
                                        className={`${btnBase} disabled:opacity-50`}
                                    >
                                        <span className="material-symbols-outlined text-[15px]">
                                            auto_fix_high
                                        </span>
                                    </button>
                                </InlineTooltip>
                            </>
                        )}

                        {/* Instant Auto-Route Traces */}
                        <div className="w-[1px] h-4 bg-white/[0.08] mx-0.5 shrink-0" />
                        <InlineTooltip
                            label={
                                isRoutingDeferred
                                    ? 'Routing Copper Traces...'
                                    : placementDirty
                                      ? 'Auto-Route Updated Traces'
                                      : 'Auto-Route Copper'
                            }
                            side="top"
                        >
                            <button
                                type="button"
                                disabled={isRoutingDeferred}
                                onClick={onRouteNow}
                                aria-label="Auto-Route"
                                className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0 disabled:opacity-60 ${
                                    placementDirty || isRoutingDeferred
                                        ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                                        : 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white'
                                }`}
                            >
                                <span
                                    className={`material-symbols-outlined text-[15px] ${
                                        isRoutingDeferred ? 'animate-spin' : ''
                                    }`}
                                >
                                    {isRoutingDeferred ? 'progress_activity' : 'conversion_path'}
                                </span>
                            </button>
                        </InlineTooltip>
                    </>
                )}

                {/* Single-component quick inspection actions */}
                {!isMulti && (
                    <>
                        <InlineTooltip
                            label={dimOthers ? 'Show All Parts' : 'Spotlight Component'}
                            side="top"
                        >
                            <button
                                type="button"
                                onClick={onToggleDimOthers}
                                aria-label="Spotlight"
                                className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0 ${
                                    dimOthers
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[14px]">flare</span>
                            </button>
                        </InlineTooltip>
                        {canViewSchematic && (
                            <InlineTooltip label="View in Schematic" side="top">
                                <button
                                    type="button"
                                    onClick={onViewSchematic}
                                    aria-label="View in Schematic"
                                    className={btnBase}
                                >
                                    <span className="material-symbols-outlined text-[14px]">schema</span>
                                </button>
                            </InlineTooltip>
                        )}
                        {canViewPcb && (
                            <InlineTooltip label="View in 2D PCB" side="top">
                                <button
                                    type="button"
                                    onClick={onViewPcb}
                                    aria-label="View in 2D PCB"
                                    className={btnBase}
                                >
                                    <span className="material-symbols-outlined text-[14px]">layers</span>
                                </button>
                            </InlineTooltip>
                        )}
                        {onMentionInArc && (
                            <InlineTooltip label="Mention in Chat" side="top">
                                <button
                                    type="button"
                                    onClick={onMentionInArc}
                                    aria-label="Mention in Chat"
                                    className={btnBase}
                                >
                                    <span className="material-symbols-outlined text-[14px]">
                                        alternate_email
                                    </span>
                                </button>
                            </InlineTooltip>
                        )}
                    </>
                )}

                {/* Dismiss */}
                <InlineTooltip label="Clear selection (Esc)" side="top">
                    <button
                        type="button"
                        onClick={onClearSelection}
                        aria-label="Clear selection"
                        className="w-6 h-6 rounded-lg bg-[#222834] hover:bg-[#EF4444] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0"
                    >
                        <span className="material-symbols-outlined text-[13px]">close</span>
                    </button>
                </InlineTooltip>
            </div>
        </div>
    );
};
