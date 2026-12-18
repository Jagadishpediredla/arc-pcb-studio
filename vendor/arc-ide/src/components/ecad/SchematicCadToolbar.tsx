import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { InlineTooltip } from '../Common/InlineTooltip';
import { type SchCadTool, type SchGridStyle } from './schCadTypes';
import type { PendingLabelDialogState } from './useSchematicCadController';

interface SchematicCadToolbarProps {
    activeTool: SchCadTool;
    showGrid: boolean;
    onToggleGrid: () => void;
    selectedRef: string | null;
    canDeleteSelection: boolean;
    canRotateSelection: boolean;
    undoCount: number;
    redoCount: number;
    canUndo?: boolean;
    canRedo?: boolean;
    currentVersionTag?: string | null;
    currentVersionDateLabel?: string | null;
    undoTargetTag?: string | null;
    redoTargetTag?: string | null;
    isGitPanelOpen?: boolean;
    onToggleGitPanel?: () => void;
    statusToast: string | null;
    labelDialog: PendingLabelDialogState | null;
    onSelectTool: (tool: SchCadTool) => void;
    onUndo: () => void;
    onRedo: () => void;
    onRotateSelected: () => void;
    onMirrorSelected: (axis: 'x' | 'y') => void;
    onDeleteSelected: () => void;
    onConfirmLabel: (text: string, angle: number) => void;
    onCancelLabel: () => void;
}

const TOOL_ITEMS: Array<{ id: SchCadTool; icon: string; label: string }> = [
    { id: 'select', icon: 'near_me', label: 'Select (V / Esc)' },
    { id: 'wire', icon: 'timeline', label: 'Wire (W)' },
    { id: 'label', icon: 'label', label: 'Net Label (L)' },
    { id: 'global_label', icon: 'flag', label: 'Global Label (G)' },
    { id: 'junction', icon: 'adjust', label: 'Junction (J)' },
    { id: 'no_connect', icon: 'close', label: 'No Connect (Q)' },
    { id: 'delete', icon: 'backspace', label: 'Erase (D)' },
];

const LABEL_ANGLES = [0, 90, 180, 270] as const;

export const SchematicCadToolbar: React.FC<SchematicCadToolbarProps> = ({
    activeTool,
    showGrid,
    onToggleGrid,
    selectedRef,
    canDeleteSelection,
    canRotateSelection,
    undoCount,
    redoCount,
    canUndo,
    canRedo,
    currentVersionTag,
    currentVersionDateLabel,
    undoTargetTag,
    redoTargetTag,
    isGitPanelOpen,
    onToggleGitPanel,
    statusToast,
    labelDialog,
    onSelectTool,
    onUndo,
    onRedo,
    onRotateSelected,
    onMirrorSelected,
    onDeleteSelected,
    onConfirmLabel,
    onCancelLabel,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [draftText, setDraftText] = useState('');
    const [draftAngle, setDraftAngle] = useState<number>(0);

    useEffect(() => {
        setDraftText(labelDialog?.initialText || '');
        setDraftAngle(labelDialog?.angle ?? 0);
    }, [labelDialog]);

    const activeMeta = TOOL_ITEMS.find((t) => t.id === activeTool);
    const triggerIcon = activeTool !== 'select' && activeMeta ? activeMeta.icon : 'handyman';
    const effectiveCanUndo = canUndo ?? undoCount > 0;
    const effectiveCanRedo = canRedo ?? redoCount > 0;
    const undoTooltip = currentVersionDateLabel
        ? `Undo${undoTargetTag ? ` to ${undoTargetTag}` : "" } (Ctrl+Z) · Present: ${currentVersionDateLabel}`
        : `Undo (Ctrl+Z · ${undoCount})`;
    const redoTooltip = currentVersionDateLabel
        ? `Redo${redoTargetTag ? ` to ${redoTargetTag}` : "" } (Ctrl+Y) · Present: ${currentVersionDateLabel}`
        : `Redo (Ctrl+Y · ${redoCount})`;
    const historyTooltip = currentVersionDateLabel
        ? `Version History · Present: ${currentVersionDateLabel}`
        : 'Version History';

    return (
        <>
            {/* Top-left collapsible opaque CAD dock + Single Grid Toggle */}
            <div
                onMouseDown={(e) => e.stopPropagation()}
                onMouseUp={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className="absolute left-3 top-3 z-20 flex items-start gap-2 select-none"
            >
                <motion.div
                    layout
                    transition={{ layout: { duration: 0.22, ease: [0.16, 1, 0.3, 1] } }}
                    className="overflow-hidden rounded-xl bg-card border-0 flex flex-col items-center p-0.5 gap-1 shadow-[0_10px_28px_rgba(0,0,0,0.58)]"
                >
                    <button
                        type="button"
                        aria-label={isOpen ? 'Close Schematic Tools' : 'Open Schematic Tools'}
                        onClick={() => setIsOpen((prev) => !prev)}
                        className={`w-8 h-8 rounded-lg border-0 flex items-center justify-center cursor-pointer transition-colors ${
                            isOpen
                                ? 'bg-elevated hover:bg-[#252C3A] text-text-secondary hover:text-white'
                                : activeTool !== 'select'
                                ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                                : 'bg-transparent hover:bg-elevated text-text-primary'
                        }`}
                    >
                        <motion.span
                            key={isOpen ? 'close-icon' : 'tool-icon'}
                            initial={{ rotate: -90, opacity: 0, scale: 0.8 }}
                            animate={{ rotate: 0, opacity: 1, scale: 1 }}
                            exit={{ rotate: 90, opacity: 0, scale: 0.8 }}
                            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                            className="material-symbols-outlined text-[17px]"
                        >
                            {isOpen ? 'close' : triggerIcon}
                        </motion.span>
                    </button>

                    <AnimatePresence initial={false}>
                        {isOpen && (
                            <motion.div
                                key="sch-cad-tools-expansion"
                                initial={{ opacity: 0, height: 0 }}
                                animate={{ opacity: 1, height: 'auto' }}
                                exit={{ opacity: 0, height: 0 }}
                                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                                className="overflow-hidden flex flex-col items-center gap-1 pt-0.5"
                            >
                                <div className="w-5 h-[1px] bg-white/[0.08] my-0.5" />

                                {TOOL_ITEMS.map((item) => {
                                    const active = activeTool === item.id;
                                    return (
                                        <InlineTooltip key={item.id} label={item.label} side="right" className="inline-flex">
                                            <button
                                                type="button"
                                                aria-label={item.label}
                                                onClick={() => onSelectTool(item.id)}
                                                className={`w-8 h-8 rounded-lg border-0 flex items-center justify-center cursor-pointer transition-colors ${
                                                    active
                                                        ? 'bg-[#2563EB] text-white shadow-sm'
                                                        : 'bg-transparent text-text-secondary hover:bg-elevated hover:text-white'
                                                }`}
                                            >
                                                <span className="material-symbols-outlined text-[16px]">{item.icon}</span>
                                            </button>
                                        </InlineTooltip>
                                    );
                                })}

                                <div className="w-5 h-[1px] bg-white/[0.08] my-0.5" />

                                <InlineTooltip label="Rotate 90° (R)" side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!canRotateSelection}
                                        onClick={onRotateSelected}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-text-secondary hover:bg-elevated hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">rotate_left</span>
                                    </button>
                                </InlineTooltip>

                                <InlineTooltip label="Mirror X (X)" side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!selectedRef}
                                        onClick={() => onMirrorSelected('x')}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-text-secondary hover:bg-elevated hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">flip</span>
                                    </button>
                                </InlineTooltip>

                                <InlineTooltip label="Mirror Y (Y)" side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!selectedRef}
                                        onClick={() => onMirrorSelected('y')}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-text-secondary hover:bg-elevated hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px] rotate-90">flip</span>
                                    </button>
                                </InlineTooltip>

                                <InlineTooltip label="Delete (Del)" side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!canDeleteSelection}
                                        onClick={onDeleteSelected}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-[#F87171] hover:bg-[#26161B] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">delete</span>
                                    </button>
                                </InlineTooltip>

                                <div className="w-5 h-[1px] bg-white/[0.08] my-0.5" />

                                <InlineTooltip label={undoTooltip} side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!effectiveCanUndo}
                                        onClick={onUndo}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-text-secondary hover:bg-elevated hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">undo</span>
                                    </button>
                                </InlineTooltip>

                                <InlineTooltip label={redoTooltip} side="right" className="inline-flex">
                                    <button
                                        type="button"
                                        disabled={!effectiveCanRedo}
                                        onClick={onRedo}
                                        className="w-8 h-8 rounded-lg border-0 flex items-center justify-center text-text-secondary hover:bg-elevated hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">redo</span>
                                    </button>
                                </InlineTooltip>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </motion.div>

                {/* Single Sleek KiCad Standard Grid Toggle (Dots Only, 50 mil) */}
                <div className="flex items-center rounded-xl bg-card border-0 p-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.58)]">
                    <button
                        type="button"
                        aria-label="Toggle grid"
                        aria-pressed={showGrid}
                        onClick={onToggleGrid}
                        className={`flex h-8 w-8 items-center justify-center rounded-lg border-0 cursor-pointer transition-colors ${
                            showGrid ? 'bg-[#2563EB] text-white shadow-sm' : 'bg-transparent text-text-secondary hover:bg-elevated hover:text-white'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">grid_on</span>
                    </button>
                </div>

                {/* Infinite Git Undo / Version History / Redo Bar */}
                <div
                    className="h-9 rounded-xl bg-[#161B24] border-0 px-1.5 flex items-center gap-1 text-[11px] text-[#E2E8F0]"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                >
                    <InlineTooltip label={undoTooltip} side="bottom">
                        <button
                            type="button"
                            disabled={!effectiveCanUndo}
                            onClick={onUndo}
                            aria-label="Undo"
                            className={`w-7 h-7 rounded-lg flex items-center justify-center border-0 transition-colors ${
                                effectiveCanUndo
                                    ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                    : 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[15px]">undo</span>
                        </button>
                    </InlineTooltip>
                    {onToggleGitPanel && (
                        <InlineTooltip label={historyTooltip} side="bottom">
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
                                <span className="font-mono text-[10.5px] font-semibold">
                                    {currentVersionTag || 'v1'}
                                </span>
                            </button>
                        </InlineTooltip>
                    )}
                    <InlineTooltip label={redoTooltip} side="bottom">
                        <button
                            type="button"
                            disabled={!effectiveCanRedo}
                            onClick={onRedo}
                            aria-label="Redo"
                            className={`w-7 h-7 rounded-lg flex items-center justify-center border-0 transition-colors ${
                                effectiveCanRedo
                                    ? 'bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white cursor-pointer'
                                    : 'bg-[#1A1F2B] text-[#4B5563] cursor-not-allowed'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[15px]">redo</span>
                        </button>
                    </InlineTooltip>
                </div>
            </div>

            {statusToast && (
                <div
                    className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 rounded-xl bg-card border-0 px-3 py-1.5 text-[11px] font-medium text-text-primary"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                >
                    {statusToast}
                </div>
            )}

            {labelDialog && (
                <div
                    onMouseDown={(e) => e.stopPropagation()}
                    onMouseUp={(e) => e.stopPropagation()}
                    className="absolute inset-0 z-40 flex items-center justify-center bg-[#090B0E]/80"
                >
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            const clean = draftText.trim();
                            if (clean) onConfirmLabel(clean, draftAngle);
                        }}
                        className="w-72 rounded-xl bg-card border-0 p-4 flex flex-col gap-3"
                        style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.65)' }}
                    >
                        <div className="text-[12px] font-semibold text-white">
                            {labelDialog.kind === 'global_label' ? 'Global Label' : 'Net Label'}
                        </div>
                        <input
                            autoFocus
                            value={draftText}
                            onChange={(e) => setDraftText(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    onCancelLabel();
                                }
                            }}
                            placeholder="Net name..."
                            className="h-8 px-2.5 rounded-lg bg-panel border-0 text-[12px] font-mono text-white outline-none"
                        />
                        <div className="flex items-center justify-between gap-1">
                            {LABEL_ANGLES.map((ang) => (
                                <button
                                    key={ang}
                                    type="button"
                                    onClick={() => setDraftAngle(ang)}
                                    className={`flex-1 h-7 rounded-lg border-0 text-[11px] font-mono cursor-pointer transition-colors ${
                                        draftAngle === ang
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-elevated text-text-secondary hover:text-white'
                                    }`}
                                >
                                    {ang}°
                                </button>
                            ))}
                        </div>
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={onCancelLabel}
                                className="h-7 px-3 rounded-lg border-0 bg-elevated hover:bg-[#252C3A] text-[11px] text-text-secondary hover:text-white cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="h-7 px-3 rounded-lg border-0 bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] text-white font-medium cursor-pointer"
                            >
                                Place
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </>
    );
};
