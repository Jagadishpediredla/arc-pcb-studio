import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { GlidingDock, GlidingDockButton } from '../Common/GlidingDock';
import { WorkspaceBottomDock } from '../Common/WorkspaceBottomDock';
import type { DetectedSchematicBlock, SchematicViewMode } from './useSchematicBlocks';

const DOCK_BTN_GRADIENT =
    'bg-[#2E384D] bg-[linear-gradient(180deg,#3D4A66_0%,#263044_100%)] text-[#F8FAFC] hover:text-white hover:bg-[#3A4763] hover:bg-[linear-gradient(180deg,#4B5B7D_0%,#303D56_100%)] shadow-[0_2px_6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.14)]';

export interface SchematicSheetItem {
    index: number;
    name: string;
}

interface SchematicBottomDockProps {
    sheetItems: SchematicSheetItem[];
    safeSheetIdx: number;
    totalSheets: number;
    blocks: DetectedSchematicBlock[];
    viewMode: SchematicViewMode;
    activeBlockIndex: number | null;
    onSelectSheet: (sheetIdx: number) => void;
    onSelectFullSheet: () => void;
    onSelectBlock: (blockIdx: number) => void;
    onToggleCardsView: () => void;
    onShowAllBlocks: () => void;
    onStepTarget: (delta: -1 | 1) => void;
    onMenuOpenChange?: (isOpen: boolean) => void;
}

export const SchematicBottomDock: React.FC<SchematicBottomDockProps> = ({
    sheetItems,
    safeSheetIdx,
    totalSheets,
    blocks,
    viewMode,
    activeBlockIndex,
    onSelectSheet,
    onSelectFullSheet,
    onSelectBlock,
    onToggleCardsView,
    onShowAllBlocks,
    onStepTarget,
    onMenuOpenChange,
}) => {
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const setMenuOpen = setIsMenuOpen;
    const menuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        onMenuOpenChange?.(isMenuOpen);
    }, [isMenuOpen, onMenuOpenChange]);

    useEffect(() => {
        if (!isMenuOpen) return;
        const onOutside = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        const onEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMenuOpen(false);
        };
        document.addEventListener('mousedown', onOutside);
        document.addEventListener('keydown', onEsc);
        return () => {
            document.removeEventListener('mousedown', onOutside);
            document.removeEventListener('keydown', onEsc);
        };
    }, [isMenuOpen]);

    // Prevent background schematic wheel zoom while dropdown is open
    useEffect(() => {
        if (!isMenuOpen) return;
        const el = menuRef.current;
        if (!el) return;
        const stopWheel = (e: WheelEvent) => {
            e.stopPropagation();
        };
        el.addEventListener('wheel', stopWheel, { passive: false });
        return () => {
            el.removeEventListener('wheel', stopWheel);
        };
    }, [isMenuOpen]);

    const activeSheet = sheetItems[safeSheetIdx];
    const activeBlock =
        viewMode === 'block' && activeBlockIndex !== null ? blocks[activeBlockIndex] ?? null : null;
    const isInBlockMode = viewMode === 'cards' || viewMode === 'block';
    const canStep = blocks.length > 0 || totalSheets > 1;
    const canShowCards = blocks.length > 0;

    return (
        <WorkspaceBottomDock
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
        >
            <div ref={menuRef} className="relative shrink-0">
                <GlidingDock
                    dockId="sch-bottom-dock"
                    compact
                    hideSheen
                    tooltipSide="top"
                    className="h-9 bg-[#0B0E15] bg-[linear-gradient(180deg,#111622_0%,#090C12_100%)] px-1.5 gap-1.5 text-[11px] text-text-primary shadow-[0_10px_28px_rgba(0,0,0,0.65)]"
                >
                    {/* Sheet / Block Selector Dropdown Card */}
                    <GlidingDockButton
                        itemId="sch-view-select"
                        active={isMenuOpen}
                        activeTone="blue"
                        disableBounce
                        onClick={() => setMenuOpen((prev) => !prev)}
                        className={`h-7 w-[230px] px-2.5 font-medium border-0 justify-between flex items-center rounded-lg overflow-hidden shrink-0 ${
                            !isMenuOpen ? DOCK_BTN_GRADIENT : ''
                        }`}
                    >
                        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden text-left">
                            {viewMode === 'cards' ? (
                                <span className="truncate font-semibold">Blocks View</span>
                            ) : activeBlock ? (
                                <>
                                    <span
                                        className="w-2 h-2 rounded-full shrink-0 aspect-square"
                                        style={{ backgroundColor: activeBlock.color }}
                                    />
                                    <span className="font-semibold truncate flex-1 text-left text-[11px]">
                                        {activeBlock.title}
                                    </span>
                                    <span className="text-[10px] text-text-secondary font-mono shrink-0">
                                        ({activeBlock.index + 1}/{blocks.length})
                                    </span>
                                </>
                            ) : (
                                <>
                                    <span className="truncate flex-1 text-left font-semibold text-[11px]">
                                        {totalSheets > 1 ? activeSheet?.name || 'Full Sheet' : 'Full Sheet'}
                                    </span>
                                    {totalSheets > 1 && (
                                        <span className="text-[10px] text-text-secondary font-mono shrink-0">
                                            ({safeSheetIdx + 1}/{totalSheets})
                                        </span>
                                    )}
                                </>
                            )}
                        </div>
                        <motion.span
                            animate={{ rotate: isMenuOpen ? 180 : 0 }}
                            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                            className="material-symbols-outlined text-[14px] shrink-0 ml-1 select-none pointer-events-none"
                        >
                            expand_less
                        </motion.span>
                    </GlidingDockButton>

                    {/* Previous / Next Stepper */}
                    <GlidingDockButton
                        itemId="sch-prev-target"
                        tooltip={blocks.length > 0 ? 'Previous Block' : 'Previous Sheet'}
                        disabled={!canStep}
                        disableBounce
                        onClick={() => {
                            setMenuOpen(false);
                            onStepTarget(-1);
                        }}
                        className={`w-6 h-6 rounded-md border-0 ${DOCK_BTN_GRADIENT}`}
                    >
                        <span className="material-symbols-outlined text-[14px]">chevron_left</span>
                    </GlidingDockButton>
                    <GlidingDockButton
                        itemId="sch-next-target"
                        tooltip={blocks.length > 0 ? 'Next Block' : 'Next Sheet'}
                        disabled={!canStep}
                        disableBounce
                        onClick={() => {
                            setMenuOpen(false);
                            onStepTarget(1);
                        }}
                        className={`w-6 h-6 rounded-md border-0 ${DOCK_BTN_GRADIENT}`}
                    >
                        <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                    </GlidingDockButton>

                    {/* 2-Part Block View Toggle: colored in both gallery & focused block; toggles directly to Full Sheet */}
                    {canShowCards && (
                        <GlidingDockButton
                            itemId="sch-cards-view"
                            tooltip={isInBlockMode ? 'Full Sheet' : 'Blocks View'}
                            active={isInBlockMode}
                            activeTone="violet"
                            disableBounce
                            aria-label="Blocks View"
                            onClick={() => {
                                setMenuOpen(false);
                                onToggleCardsView();
                            }}
                            className={`w-7 h-7 border-0 ${!isInBlockMode ? DOCK_BTN_GRADIENT : ''}`}
                        >
                            <span className="material-symbols-outlined text-[15px]">view_column</span>
                        </GlidingDockButton>
                    )}

                    {/* Quick Sheet Switcher when Multi-Sheet */}
                    {totalSheets > 1 && (
                        <>
                            <GlidingDockButton
                                itemId="sch-prev-sheet"
                                tooltip="Previous Sheet"
                                disabled={safeSheetIdx <= 0}
                                disableBounce
                                onClick={() => {
                                    setMenuOpen(false);
                                    onSelectSheet(Math.max(0, safeSheetIdx - 1));
                                }}
                                className={`w-6 h-6 rounded-md border-0 ${DOCK_BTN_GRADIENT}`}
                            >
                                <span className="material-symbols-outlined text-[14px]">skip_previous</span>
                            </GlidingDockButton>
                            <span className="font-mono text-[10px] text-text-secondary px-1 select-none">
                                {safeSheetIdx + 1}/{totalSheets}
                            </span>
                            <GlidingDockButton
                                itemId="sch-next-sheet"
                                tooltip="Next Sheet"
                                disabled={safeSheetIdx >= totalSheets - 1}
                                disableBounce
                                onClick={() => {
                                    setMenuOpen(false);
                                    onSelectSheet(Math.min(totalSheets - 1, safeSheetIdx + 1));
                                }}
                                className={`w-6 h-6 rounded-md border-0 ${DOCK_BTN_GRADIENT}`}
                            >
                                <span className="material-symbols-outlined text-[14px]">skip_next</span>
                            </GlidingDockButton>
                        </>
                    )}
                </GlidingDock>

                {/* Upward Popover Menu — Individual Sheets & Auto-Detected Blocks */}
                <AnimatePresence>
                    {isMenuOpen && (
                        <motion.div
                            initial={{ opacity: 0, scale: 0.97, y: 6 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.97, y: 4, transition: { duration: 0.12, ease: [0.32, 0, 0.67, 0] } }}
                            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                            style={{ transformOrigin: 'bottom left' }}
                            onWheel={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            className="absolute bottom-11 left-0 z-50 w-72 rounded-xl bg-card p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.7)] border-0 flex flex-col gap-0.5 select-none"
                        >
                            {/* Full Sheets Section */}
                            <div className="px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-secondary">
                                Sheets ({Math.max(1, sheetItems.length)})
                            </div>
                            <div className="max-h-40 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 pr-0.5">
                                {sheetItems.map((sh) => {
                                    const isCurFull = sh.index === safeSheetIdx && viewMode === 'sheet';
                                    const isCurSheet = sh.index === safeSheetIdx;
                                    return (
                                        <button
                                            key={sh.index}
                                            type="button"
                                            onClick={() => {
                                                if (sh.index === safeSheetIdx) {
                                                    onSelectFullSheet();
                                                } else {
                                                    onSelectSheet(sh.index);
                                                }
                                                setMenuOpen(false);
                                            }}
                                            className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[11px] font-medium transition-colors cursor-pointer border-0 ${
                                                isCurFull
                                                    ? 'bg-[#2563EB] text-white'
                                                    : isCurSheet
                                                    ? 'bg-elevated text-white'
                                                    : 'bg-transparent text-text-primary hover:bg-elevated'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                <span className="font-mono text-[10px] opacity-75 shrink-0">
                                                    {sh.index + 1}.
                                                </span>
                                                <span className="truncate">{sh.name}</span>
                                            </div>
                                            {isCurFull && (
                                                <span className="material-symbols-outlined text-[14px] shrink-0">
                                                    check
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="h-px bg-white/[0.06] my-1" />

                            {/* Auto-Detected Functional Blocks Section */}
                            <div className="px-2 py-0.5 flex items-center justify-between">
                                <span className="text-[9px] font-bold uppercase tracking-wider text-text-secondary">
                                    Blocks ({blocks.length})
                                </span>
                            </div>

                            {blocks.length === 0 ? (
                                <div className="px-2.5 py-2 text-[11px] text-text-secondary">
                                    No blocks detected
                                </div>
                            ) : (
                                <div className="max-h-60 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 pr-0.5">
                                    {blocks.map((blk) => {
                                        const isSelected =
                                            viewMode === 'block' && activeBlockIndex === blk.index;
                                        return (
                                            <button
                                                key={blk.id}
                                                type="button"
                                                onClick={() => {
                                                    onSelectBlock(blk.index);
                                                    setMenuOpen(false);
                                                }}
                                                className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11px] font-medium transition-colors cursor-pointer border-0 ${
                                                    isSelected
                                                        ? 'bg-[#2563EB] text-white'
                                                        : 'bg-transparent text-text-primary hover:bg-elevated'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span
                                                        className="w-2.5 h-2.5 rounded-full shrink-0"
                                                        style={{ backgroundColor: blk.color }}
                                                    />
                                                    <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere] text-left">{blk.title}</span>
                                                    {blk.kind === 'hierarchical_sheet' && (
                                                        <span className="text-[9px] uppercase font-mono px-1.5 py-0.2 rounded bg-white/10 text-[#38BDF8] shrink-0">
                                                            Sheet
                                                        </span>
                                                    )}
                                                </div>
                                                {isSelected && (
                                                    <span className="material-symbols-outlined text-[14px] shrink-0">
                                                        check
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </WorkspaceBottomDock>
    );
};
