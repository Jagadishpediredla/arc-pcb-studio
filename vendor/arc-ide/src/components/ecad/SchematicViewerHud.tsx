import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useEcadStore } from '../../stores/ecadStore';
import { InlineTooltip } from '../Common/InlineTooltip';
import { NO_BOUNCE_TRANSITION } from '../Common/SotaMotion';
import { mentionCircuitComponentToArc } from './ecadMentionHelper';
import { formatNetDisplayName } from './ecadNetUtils';
import { netNamesMatch } from './ecadSchTypes';
import type { HoveredSchematicItem } from './schematicCanvasRenderer';
import { SchematicBottomDock, type SchematicSheetItem } from './SchematicBottomDock';
import type { DetectedSchematicBlock, SchematicViewMode } from './useSchematicBlocks';
import type { EcadNetlistData, EcadProjectInfo } from '../../stores/ecad/ecadTypes';

interface SchematicViewerHudProps {
    containerWidth: number;
    containerHeight?: number;
    selectedAnchorPos?: { x: number; y: number } | null;
    spotlight?: boolean;
    onToggleSpotlight?: () => void;
    dragging: boolean;
    hasAsset: boolean;
    hoveredItem: HoveredSchematicItem | null;
    selectedRef: string | null;
    selectedNet: string | null;
    selectedNetOccurrencesCount?: number;
    activeNetOccurrenceIndex?: number;
    onStepNetOccurrence?: (delta: -1 | 1) => void;
    selectedCompValue?: string;
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    zoomLabelRef: React.RefObject<HTMLSpanElement | null>;
    sheetItems: SchematicSheetItem[];
    safeSheetIdx: number;
    totalSheets: number;
    blocks: DetectedSchematicBlock[];
    viewMode: SchematicViewMode;
    activeBlockIndex: number | null;
    onSelectRef: (ref: string | null) => void;
    onSelectNet: (net: string | null) => void;
    onSetActiveTab: (tab: 'schematic' | 'pcb_2d' | 'pcb_3d') => void;
    onSetActiveSheetIndex: (idx: number) => void;
    onSelectFullSheet: () => void;
    onSelectBlock: (blockIdx: number) => void;
    onToggleCardsView: () => void;
    onShowAllBlocks: () => void;
    onStepTarget: (delta: -1 | 1) => void;
    onZoomBy: (factor: number) => void;
    onFit: () => void;
    onMenuOpenChange?: (open: boolean) => void;
}

export const SchematicViewerHud: React.FC<SchematicViewerHudProps> = ({
    containerWidth,
    containerHeight,
    selectedAnchorPos,
    spotlight = false,
    onToggleSpotlight,
    dragging,
    hasAsset,
    hoveredItem,
    selectedRef,
    selectedNet,
    selectedNetOccurrencesCount,
    activeNetOccurrenceIndex,
    onStepNetOccurrence,
    selectedCompValue,
    project,
    netlist,
    zoomLabelRef,
    sheetItems,
    safeSheetIdx,
    totalSheets,
    blocks,
    viewMode,
    activeBlockIndex,
    onSelectRef,
    onSelectNet,
    onSetActiveTab,
    onSetActiveSheetIndex,
    onSelectFullSheet,
    onSelectBlock,
    onToggleCardsView,
    onShowAllBlocks,
    onStepTarget,
    onZoomBy,
    onFit,
    onMenuOpenChange,
}) => {
    const popupStyle = React.useMemo<React.CSSProperties>(() => ({
        // Net and component popups remain pinned at the exact same fixed top-right position
        position: 'absolute',
        top: '14px',
        right: '16px',
        zIndex: 25,
    }), []);
    return (
        <>
            <AnimatePresence>
                {hoveredItem && !dragging && viewMode !== 'cards' && (
                    <motion.div
                        key="sch-hover-tag"
                        initial={{ opacity: 0, scale: 0.96, y: 4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: 4 }}
                        transition={NO_BOUNCE_TRANSITION}
                        className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-full mb-3 px-2.5 py-1.5 rounded-lg bg-card text-text-primary flex items-center gap-2 select-none border-0"
                        style={{
                            left: Math.max(60, Math.min((containerWidth || 800) - 60, hoveredItem.x)),
                            top: Math.max(28, hoveredItem.y - 8),
                            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
                        }}
                    >
                        <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                                hoveredItem.type === 'component' ? 'bg-[#2563EB]' : 'bg-[#38BDF8]'
                            }`}
                        />
                        <span className="text-[11px] font-mono font-medium truncate max-w-[280px]">{hoveredItem.title}</span>
                    </motion.div>
                )}
            </AnimatePresence>

            {(selectedRef || selectedNet) && (
                <div
                    onMouseDown={(e) => e.stopPropagation()}
                    className="flex items-center gap-2 pointer-events-auto transition-all duration-150"
                    style={popupStyle}
                >
                    {selectedRef && (
                        <div
                            className="h-9 rounded-xl bg-card px-2 flex items-center gap-2 text-[11px] text-text-primary border-0"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)' }}
                        >
                            {onToggleSpotlight && (
                                <InlineTooltip label={spotlight ? "Spotlight On" : "Spotlight"} side="bottom" className="inline-flex items-center">
                                    <button
                                        type="button"
                                        onClick={onToggleSpotlight}
                                        aria-label="Spotlight"
                                        className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-colors border-0 ${
                                            spotlight
                                                ? 'bg-[#2563EB] text-white shadow-sm'
                                                : 'bg-[#1E2533] hover:bg-[#2A3446] text-[#CBD5E1] hover:text-white'
                                        }`}
                                    >
                                        <span className="material-symbols-outlined text-[14px]">flare</span>
                                    </button>
                                </InlineTooltip>
                            )}
                            <span className="w-2 h-2 rounded-full bg-[#0EA5E9] shrink-0" />
                            <span className="font-mono font-semibold text-white">
                                {selectedRef.startsWith('#') && selectedCompValue ? selectedCompValue : selectedRef}
                            </span>
                            {(selectedRef.startsWith('#') ? selectedCompValue && selectedRef : selectedCompValue) && (
                                <span className="text-text-secondary max-w-[110px] truncate">
                                    {selectedRef.startsWith('#') ? selectedRef : selectedCompValue}
                                </span>
                            )}
                            <InlineTooltip label="Clear selection" side="bottom" className="inline-flex items-center">
                                <button
                                    type="button"
                                    onClick={() => onSelectRef(null)}
                                    aria-label="Clear selection"
                                    className="w-5 h-5 rounded-md bg-[#1E2533] hover:bg-[#EF4444] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0 ml-1"
                                >
                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                </button>
                            </InlineTooltip>
                        </div>
                    )}
                    {selectedNet && (
                        <div
                            className="h-9 rounded-xl bg-card px-2.5 flex items-center gap-2 text-[11px] text-text-primary border-0"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)' }}
                        >
                            <span className="w-2 h-2 rounded-full bg-[#2563EB] shrink-0" />
                            <span className="font-mono font-semibold text-white max-w-[130px] truncate">
                                {formatNetDisplayName(
                                    (netlist?.nets || []).find((n) => netNamesMatch(n.name, selectedNet)) || selectedNet
                                )}
                            </span>

                            {selectedNetOccurrencesCount && selectedNetOccurrencesCount > 1 ? (
                                <div className="flex items-center gap-0.5 bg-[#1E2430] rounded-lg px-1 py-0.5 ml-1">
                                    <InlineTooltip label="Previous occurrence" side="bottom">
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onStepNetOccurrence?.(-1);
                                            }}
                                            aria-label="Previous net occurrence"
                                            className="w-5 h-5 rounded-md bg-[#252C3A] hover:bg-[#323B4E] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0"
                                        >
                                            <span className="material-symbols-outlined text-[13px]">chevron_left</span>
                                        </button>
                                    </InlineTooltip>

                                    <span className="font-mono text-[10px] font-semibold text-[#38BDF8] px-1.5 select-none">
                                        {(activeNetOccurrenceIndex ?? 0) + 1} / {selectedNetOccurrencesCount}
                                    </span>

                                    <InlineTooltip label="Next occurrence" side="bottom">
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onStepNetOccurrence?.(1);
                                            }}
                                            aria-label="Next net occurrence"
                                            className="w-5 h-5 rounded-md bg-[#252C3A] hover:bg-[#323B4E] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0"
                                        >
                                            <span className="material-symbols-outlined text-[13px]">chevron_right</span>
                                        </button>
                                    </InlineTooltip>
                                </div>
                            ) : selectedNetOccurrencesCount === 1 ? (
                                <span className="font-mono text-[10px] text-text-secondary px-1 select-none">
                                    1 / 1
                                </span>
                            ) : null}

                            <InlineTooltip label="Clear selection" side="bottom" className="inline-flex items-center">
                                <button
                                    type="button"
                                    onClick={() => onSelectNet(null)}
                                    aria-label="Clear selection"
                                    className="w-5 h-5 rounded-md bg-[#1E2533] hover:bg-[#EF4444] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0 ml-0.5"
                                >
                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                </button>
                            </InlineTooltip>
                        </div>
                    )}
                    {project && (
                        <>
                            <InlineTooltip
                                label={!project.pcb_path ? 'PCB not created yet' : 'View on PCB'}
                                side="bottom"
                                className="inline-flex items-center"
                            >
                                <button
                                    type="button"
                                    aria-label={`View ${selectedRef || selectedNet} on PCB`}
                                    onClick={() => onSetActiveTab('pcb_2d')}
                                    className="w-9 h-9 rounded-xl bg-elevated hover:bg-[#252C3A] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                    style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                                >
                                    <span className="material-symbols-outlined text-[16px] text-[#10B981]">layers</span>
                                </button>
                            </InlineTooltip>
                            <InlineTooltip
                                label={!project.pcb_path ? '3D not created yet' : 'View in 3D'}
                                side="bottom"
                                className="inline-flex items-center"
                            >
                                <button
                                    type="button"
                                    aria-label={`View ${selectedRef || selectedNet} in 3D`}
                                    onClick={() => onSetActiveTab('pcb_3d')}
                                    className="w-9 h-9 rounded-xl bg-elevated hover:bg-[#252C3A] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                    style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                                >
                                    <span className="material-symbols-outlined text-[16px] text-[#A855F7]">view_in_ar</span>
                                </button>
                            </InlineTooltip>
                        </>
                    )}
                    {selectedRef && (
                        <InlineTooltip label="Mention in Arc" side="bottom" className="inline-flex items-center">
                            <button
                                type="button"
                                aria-label={`Mention ${selectedRef} to Arc`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const st = useEcadStore.getState();
                                    mentionCircuitComponentToArc({
                                        reference: selectedRef,
                                        value: selectedCompValue || '',
                                        project: st.project,
                                        netlist: st.netlist,
                                        activeTab: st.activeTab,
                                        activeSheetIndex: st.activeSheetIndex,
                                        pcb2dStack3d: st.pcb2dStack3d,
                                    });
                                }}
                                className="w-9 h-9 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                style={{ boxShadow: '0 6px 18px rgba(124, 58, 237, 0.45)' }}
                            >
                                <span className="material-symbols-outlined text-[16px]">alternate_email</span>
                            </button>
                        </InlineTooltip>
                    )}
                </div>
            )}

            {(hasAsset || totalSheets > 0) && (
                <SchematicBottomDock
                    sheetItems={sheetItems}
                    safeSheetIdx={safeSheetIdx}
                    totalSheets={totalSheets}
                    blocks={blocks}
                    viewMode={viewMode}
                    activeBlockIndex={activeBlockIndex}
                    onSelectSheet={onSetActiveSheetIndex}
                    onSelectFullSheet={onSelectFullSheet}
                    onSelectBlock={onSelectBlock}
                    onToggleCardsView={onToggleCardsView}
                    onShowAllBlocks={onShowAllBlocks}
                    onStepTarget={onStepTarget}
                    onMenuOpenChange={onMenuOpenChange}
                />
            )}
        </>
    );
};
