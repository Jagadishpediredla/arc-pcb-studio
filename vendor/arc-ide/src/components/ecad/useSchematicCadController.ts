import { invoke } from '@tauri-apps/api/core';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useEcadStore } from '../../stores/ecadStore';
import {
    fetchEcadGitHistory,
    redoEcadGitDomain,
    undoEcadGitDomain,
    useEcadGitVcs,
} from '../../services/ecad/ecadGitVcsService';
import type { KicadSheetGraphResult, SchLabelAnchor } from './ecadSchTypes';
import {
    KICAD_SCHEMATIC_GRID_MM,
    roundMm,
    snapToKicadGrid,
    type SchCadDraftState,
    type SchCadTool,
    type SchSelectedProperty,
    type SchSelectedWire,
    type SchSnapTarget,
} from './schCadTypes';
import { findNearestSnapTarget } from './schematicCadHitTest';
import { handleCadPointerDown, handleCadPointerUp } from './schematicCadPointerHandlers';
import type { CanvasViewportState } from './useCanvasViewport';

interface SchInteractiveResult {
    ok: boolean;
    revision: string;
    undo_token?: string | null;
    summary: string;
    updated_sch_text: string;
}

export interface PendingLabelDialogState {
    kind: 'label' | 'global_label';
    x: number;
    y: number;
    angle: number;
    initialText: string;
    oldX?: number;
    oldY?: number;
    oldText?: string;
}

const MAX_UNDO_SNAPSHOTS = 60;
const SVG_REFRESH_DEBOUNCE_MS = 500;

interface UseSchematicCadControllerArgs {
    isActive: boolean;
    projectRoot?: string | null;
    activeSheetPath: string | null | undefined;
    selectedRef: string | null;
    selectedNet: string | null;
    selectRef: (ref: string | null) => void;
    selectNet: (net: string | null) => void;
    containerRef: React.RefObject<HTMLDivElement | null>;
    vpRef: React.MutableRefObject<CanvasViewportState>;
    graphRef: React.MutableRefObject<KicadSheetGraphResult | null>;
    currentSchTextRef: React.MutableRefObject<string | null>;
    gridStepMmRef: React.MutableRefObject<number>;
    applyImmediateSchText: (schText: string) => void;
    renderSchematic: () => Promise<void>;
    scheduleDraw: (immediate?: boolean) => void;
}

export function useSchematicCadController({
    isActive,
    projectRoot,
    activeSheetPath,
    selectedRef,
    selectedNet,
    selectRef,
    selectNet,
    containerRef,
    vpRef,
    graphRef,
    currentSchTextRef,
    gridStepMmRef,
    applyImmediateSchText,
    renderSchematic,
    scheduleDraw,
}: UseSchematicCadControllerArgs) {
    const [activeTool, setActiveToolState] = useState<SchCadTool>('select');
    const [selectedWire, setSelectedWire] = useState<SchSelectedWire | null>(null);
    const [selectedLabel, setSelectedLabel] = useState<SchLabelAnchor | null>(null);
    const [selectedProp, setSelectedProp] = useState<SchSelectedProperty | null>(null);
    const [undoCount, setUndoCount] = useState(0);
    const [redoCount, setRedoCount] = useState(0);
    const [statusToast, setStatusToast] = useState<string | null>(null);
    const [labelDialog, setLabelDialog] = useState<PendingLabelDialogState | null>(null);

    const gitVcs = useEcadGitVcs(projectRoot, 'schematic', activeSheetPath ?? "");
    const gitBusyRef = useRef(false);
    const undoStackRef = useRef<string[]>([]);
    const redoStackRef = useRef<string[]>([]);
    const diskSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
    const svgRefreshTimerRef = useRef<number | null>(null);

    const draftRef = useRef<SchCadDraftState>({});
    const dragOriginRef = useRef<{ wx: number; wy: number; moved: boolean } | null>(null);
    const selectedWireRef = useRef<SchSelectedWire | null>(null);
    const selectedLabelRef = useRef<SchLabelAnchor | null>(null);
    const selectedPropRef = useRef<SchSelectedProperty | null>(null);
    const snapTargetRef = useRef<SchSnapTarget | null>(null);
    const lastCursorPublishRef = useRef(-Infinity);
    const activeToolRef = useRef<SchCadTool>(activeTool);

    selectedWireRef.current = selectedWire;
    selectedLabelRef.current = selectedLabel;
    selectedPropRef.current = selectedProp;
    activeToolRef.current = activeTool;

    const setSnapTarget = useCallback((target: SchSnapTarget | null) => {
        snapTargetRef.current = target;
    }, []);

    const setActiveTool = useCallback(
        (tool: SchCadTool) => {
            activeToolRef.current = tool;
            setActiveToolState(tool);
            draftRef.current = {};
            dragOriginRef.current = null;
            if (tool === 'select') {
                snapTargetRef.current = null;
            }
            scheduleDraw(true);
        },
        [scheduleDraw]
    );

    // Clear in-memory S-expression undo/redo stacks when switching schematic sheets
    useEffect(() => {
        undoStackRef.current = [];
        redoStackRef.current = [];
        setUndoCount(0);
        setRedoCount(0);
        draftRef.current = {};
        dragOriginRef.current = null;
        if (svgRefreshTimerRef.current !== null) {
            window.clearTimeout(svgRefreshTimerRef.current);
            svgRefreshTimerRef.current = null;
        }
    }, [activeSheetPath]);

    useEffect(() => {
        return () => {
            if (svgRefreshTimerRef.current !== null) {
                window.clearTimeout(svgRefreshTimerRef.current);
                svgRefreshTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (!statusToast) return;
        const timer = window.setTimeout(() => setStatusToast(null), 2200);
        return () => window.clearTimeout(timer);
    }, [statusToast]);

    // Sync canvas immediately when user restores or reverts a schematic version from the Git side panel
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onVcsRestored = (ev: Event) => {
            const detail = (ev as CustomEvent<{
                domain?: string;
                projectRoot?: string;
                restoredFile?: string | null;
                restoredText?: string | null;
            }>).detail;
            if (!detail || detail.domain !== 'schematic') return;
            if (projectRoot && detail.projectRoot && detail.projectRoot.toLowerCase() !== projectRoot.toLowerCase()) {
                return;
            }
            undoStackRef.current = [];
            redoStackRef.current = [];
            setUndoCount(0);
            setRedoCount(0);
            if (detail.restoredText) {
                applyImmediateSchText(detail.restoredText);
            }
        };
        window.addEventListener('arc:ecad-vcs-restored', onVcsRestored);
        return () => window.removeEventListener('arc:ecad-vcs-restored', onVcsRestored);
    }, [applyImmediateSchText, projectRoot]);

    const scheduleBackgroundSvgRefresh = useCallback(() => {
        if (svgRefreshTimerRef.current !== null) {
            window.clearTimeout(svgRefreshTimerRef.current);
        }
        svgRefreshTimerRef.current = window.setTimeout(() => {
            svgRefreshTimerRef.current = null;
            // Ensure all queued disk writes have flushed before kicad-cli exports the fresh SVG
            void diskSyncQueueRef.current.then(() => renderSchematic());
        }, SVG_REFRESH_DEBOUNCE_MS);
    }, [renderSchematic]);

    const enqueueDiskSchSync = useCallback(
        (sheetPath: string, schText: string, summary: string) => {
            diskSyncQueueRef.current = diskSyncQueueRef.current
                .then(async () => {
                    await invoke<SchInteractiveResult>('ecad_interactive_sch_edit', {
                        file: sheetPath,
                        op: { action: 'set_sch_text', text: schText, summary },
                    });
                })
                .catch((err: unknown) => {
                    setStatusToast(err instanceof Error ? err.message : String(err));
                });
        },
        []
    );

    const screenToWorld = useCallback(
        (clientX: number, clientY: number): { wx: number; wy: number } | null => {
            const container = containerRef.current;
            if (!container) return null;
            const rect = container.getBoundingClientRect();
            const vp = vpRef.current;
            return {
                wx: vp.cx + (clientX - rect.left - rect.width * 0.5) / vp.scale,
                wy: vp.cy + (clientY - rect.top - rect.height * 0.5) / vp.scale,
            };
        },
        [containerRef, vpRef]
    );

    const runInteractiveEdit = useCallback(
        async (op: Record<string, unknown>) => {
            if (!activeSheetPath) return;
            const beforeText = currentSchTextRef.current;
            // Wait for any pending undo/redo disk write so the Rust backend reads the exact current text
            await diskSyncQueueRef.current;
            try {
                const res = await invoke<SchInteractiveResult>('ecad_interactive_sch_edit', {
                    file: activeSheetPath,
                    op,
                });
                if (res.updated_sch_text) {
                    if (beforeText && beforeText !== res.updated_sch_text) {
                        const nextUndo = [...undoStackRef.current, beforeText];
                        if (nextUndo.length > MAX_UNDO_SNAPSHOTS) nextUndo.shift();
                        undoStackRef.current = nextUndo;
                        redoStackRef.current = [];
                        setUndoCount(nextUndo.length);
                        setRedoCount(0);
                    }
                    applyImmediateSchText(res.updated_sch_text);
                }
                setStatusToast(res.summary);
                scheduleBackgroundSvgRefresh();
                if (projectRoot) {
                    void fetchEcadGitHistory(projectRoot, 'schematic', false);
                }
            } catch (err: unknown) {
                setStatusToast(err instanceof Error ? err.message : String(err));
            }
        },
        [activeSheetPath, applyImmediateSchText, currentSchTextRef, projectRoot, scheduleBackgroundSvgRefresh]
    );

    // Git2-backed infinite Undo with instant canvas repaint (falls back to in-memory stack if non-Tauri)
    const handleUndo = useCallback(() => {
        if (projectRoot && gitVcs.historyState) {
            if (!gitVcs.historyState.can_undo || gitBusyRef.current) return;
            gitBusyRef.current = true;
            void (async () => {
                try {
                    await diskSyncQueueRef.current;
                    const next = await undoEcadGitDomain(projectRoot, 'schematic');
                    if (next) {
                        undoStackRef.current = [];
                        redoStackRef.current = [];
                        setUndoCount(0);
                        setRedoCount(0);
                        if (next.restored_primary_text) {
                            applyImmediateSchText(next.restored_primary_text);
                        }
                        setStatusToast(next.current_tag ? `Undo · ${next.current_tag}` : 'Undo');
                        scheduleBackgroundSvgRefresh();
                    }
                } finally {
                    gitBusyRef.current = false;
                }
            })();
            return;
        }
        if (!activeSheetPath || undoStackRef.current.length === 0) return;
        const prevText = undoStackRef.current[undoStackRef.current.length - 1];
        const curText = currentSchTextRef.current;
        undoStackRef.current = undoStackRef.current.slice(0, -1);
        if (curText) {
            const nextRedo = [...redoStackRef.current, curText];
            if (nextRedo.length > MAX_UNDO_SNAPSHOTS) nextRedo.shift();
            redoStackRef.current = nextRedo;
        }
        setUndoCount(undoStackRef.current.length);
        setRedoCount(redoStackRef.current.length);

        applyImmediateSchText(prevText);
        setStatusToast('Undo');
        enqueueDiskSchSync(activeSheetPath, prevText, 'Undo');
        scheduleBackgroundSvgRefresh();
    }, [
        activeSheetPath,
        applyImmediateSchText,
        currentSchTextRef,
        enqueueDiskSchSync,
        gitVcs.historyState,
        projectRoot,
        scheduleBackgroundSvgRefresh,
    ]);

    // Git2-backed infinite Redo with instant canvas repaint (falls back to in-memory stack if non-Tauri)
    const handleRedo = useCallback(() => {
        if (projectRoot && gitVcs.historyState) {
            if (!gitVcs.historyState.can_redo || gitBusyRef.current) return;
            gitBusyRef.current = true;
            void (async () => {
                try {
                    await diskSyncQueueRef.current;
                    const next = await redoEcadGitDomain(projectRoot, 'schematic');
                    if (next) {
                        undoStackRef.current = [];
                        redoStackRef.current = [];
                        setUndoCount(0);
                        setRedoCount(0);
                        if (next.restored_primary_text) {
                            applyImmediateSchText(next.restored_primary_text);
                        }
                        setStatusToast(next.current_tag ? `Redo · ${next.current_tag}` : 'Redo');
                        scheduleBackgroundSvgRefresh();
                    }
                } finally {
                    gitBusyRef.current = false;
                }
            })();
            return;
        }
        if (!activeSheetPath || redoStackRef.current.length === 0) return;
        const nextText = redoStackRef.current[redoStackRef.current.length - 1];
        const curText = currentSchTextRef.current;
        redoStackRef.current = redoStackRef.current.slice(0, -1);
        if (curText) {
            const nextUndo = [...undoStackRef.current, curText];
            if (nextUndo.length > MAX_UNDO_SNAPSHOTS) nextUndo.shift();
            undoStackRef.current = nextUndo;
        }
        setUndoCount(undoStackRef.current.length);
        setRedoCount(redoStackRef.current.length);

        applyImmediateSchText(nextText);
        setStatusToast('Redo');
        enqueueDiskSchSync(activeSheetPath, nextText, 'Redo');
        scheduleBackgroundSvgRefresh();
    }, [
        activeSheetPath,
        applyImmediateSchText,
        currentSchTextRef,
        enqueueDiskSchSync,
        gitVcs.historyState,
        projectRoot,
        scheduleBackgroundSvgRefresh,
    ]);

    const cancelActiveToolOrRoute = useCallback((): boolean => {
        if (labelDialog) {
            setLabelDialog(null);
            setActiveTool('select');
            return true;
        }
        const hasDraft = Boolean(
            draftRef.current.wireRoute ||
                draftRef.current.symbolDrag ||
                draftRef.current.wireDrag ||
                draftRef.current.labelDrag ||
                draftRef.current.propertyDrag
        );
        if (hasDraft) {
            draftRef.current = {};
            dragOriginRef.current = null;
            setActiveTool('select');
            return true;
        }
        if (activeToolRef.current !== 'select') {
            setActiveTool('select');
            return true;
        }
        return false;
    }, [labelDialog, setActiveTool]);

    const handleRotateSelected = useCallback(() => {
        if (selectedRef) {
            void runInteractiveEdit({
                action: 'rotate_symbol',
                reference: selectedRef,
                clockwise: false,
                rubber_band: true,
            });
        } else if (selectedLabel) {
            const nextAngle = ((selectedLabel.angle || 0) + 90) % 360;
            void runInteractiveEdit({
                action: 'upsert_label',
                kind: selectedLabel.kind,
                text: selectedLabel.name,
                x: selectedLabel.x,
                y: selectedLabel.y,
                angle: nextAngle,
                old_x: selectedLabel.x,
                old_y: selectedLabel.y,
                old_text: selectedLabel.name,
            });
            setSelectedLabel({ ...selectedLabel, angle: nextAngle });
        }
    }, [runInteractiveEdit, selectedLabel, selectedRef]);

    const handleMirrorSelected = useCallback(
        (axis: 'x' | 'y') => {
            if (!selectedRef) return;
            void runInteractiveEdit({ action: 'mirror_symbol', reference: selectedRef, axis, rubber_band: true });
        },
        [runInteractiveEdit, selectedRef]
    );

    const confirmLabelDialog = useCallback(
        (text: string, angle?: number) => {
            const d = labelDialog;
            if (!d) return;
            setLabelDialog(null);
            void runInteractiveEdit({
                action: 'upsert_label',
                kind: d.kind,
                text,
                x: d.x,
                y: d.y,
                angle: angle ?? d.angle,
                ...(d.oldX !== undefined ? { old_x: d.oldX } : {}),
                ...(d.oldY !== undefined ? { old_y: d.oldY } : {}),
                ...(d.oldText !== undefined ? { old_text: d.oldText } : {}),
            });
        },
        [labelDialog, runInteractiveEdit]
    );

    const handleDeleteSelected = useCallback(() => {
        if (selectedWire) {
            const s = selectedWire.seg;
            setSelectedWire(null);
            void runInteractiveEdit({ action: 'delete_wire_segment', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 });
        } else if (selectedLabel) {
            const lb = selectedLabel;
            setSelectedLabel(null);
            void runInteractiveEdit({ action: 'delete_label', text: lb.name, x: lb.x, y: lb.y });
        } else if (selectedRef) {
            const ref = selectedRef;
            selectRef(null);
            void runInteractiveEdit({ action: 'delete_symbol', reference: ref });
        }
    }, [runInteractiveEdit, selectRef, selectedLabel, selectedRef, selectedWire]);

    const getPointerCtx = useCallback(
        () => ({
            tool: activeToolRef.current,
            scale: vpRef.current.scale,
            gridStepMm: gridStepMmRef.current || KICAD_SCHEMATIC_GRID_MM,
            graph: graphRef.current,
            selectedNet,
            selectedWire: selectedWireRef.current,
            draftRef,
            dragOriginRef,
            setSnapTarget,
            setSelectedWire,
            setSelectedLabel,
            setSelectedProp,
            setLabelDialog,
            selectRef,
            selectNet,
            runInteractiveEdit,
            scheduleDraw,
        }),
        [graphRef, gridStepMmRef, runInteractiveEdit, scheduleDraw, selectNet, selectRef, selectedNet, setSnapTarget, vpRef]
    );

    const onCadMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement>): boolean => {
            if (e.button !== 0 || labelDialog) return false;
            const pt = screenToWorld(e.clientX, e.clientY);
            if (!pt) return false;
            return handleCadPointerDown(pt.wx, pt.wy, e.altKey, getPointerCtx());
        },
        [getPointerCtx, labelDialog, screenToWorld]
    );

    const onCadMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement>): boolean => {
            const pt = screenToWorld(e.clientX, e.clientY);
            if (!pt) return false;
            const gridStep = gridStepMmRef.current || KICAD_SCHEMATIC_GRID_MM;
            const snap = findNearestSnapTarget(pt.wx, pt.wy, vpRef.current.scale, graphRef.current, gridStep);
            setSnapTarget(snap);
            const now = performance.now();
            const state = useEcadStore.getState();
            const label = snap.label || null;
            const meta = state.viewportMeta;
            if (
                now - lastCursorPublishRef.current >= 50 &&
                (meta.cursorXMm !== snap.x || meta.cursorYMm !== snap.y || meta.cursorSnapLabel !== label)
            ) {
                lastCursorPublishRef.current = now;
                state.updateViewportMeta({ cursorXMm: snap.x, cursorYMm: snap.y, cursorSnapLabel: label });
            }
            const draft = draftRef.current;
            if (draft.wireRoute) {
                draft.wireRoute.cursor = { x: snap.x, y: snap.y };
                scheduleDraw(false);
                return true;
            }
            const origin = dragOriginRef.current;
            if (!origin) {
                if (activeToolRef.current !== 'select') scheduleDraw(false);
                return false;
            }
            const rawDx = pt.wx - origin.wx;
            const rawDy = pt.wy - origin.wy;
            if (Math.hypot(rawDx, rawDy) > 0.35) origin.moved = true;
            if (draft.symbolDrag) {
                draft.symbolDrag.dx = roundMm(snapToKicadGrid(rawDx, gridStep));
                draft.symbolDrag.dy = roundMm(snapToKicadGrid(rawDy, gridStep));
                scheduleDraw(false);
                return true;
            }
            if (draft.propertyDrag) {
                draft.propertyDrag.toX = roundMm(snapToKicadGrid(pt.wx, Math.min(gridStep, 0.635)));
                draft.propertyDrag.toY = roundMm(snapToKicadGrid(pt.wy, Math.min(gridStep, 0.635)));
                scheduleDraw(false);
                return true;
            }
            if (draft.labelDrag) {
                draft.labelDrag.toX = snap.x;
                draft.labelDrag.toY = snap.y;
                scheduleDraw(false);
                return true;
            }
            if (draft.wireDrag) {
                draft.wireDrag.toX = snap.x;
                draft.wireDrag.toY = snap.y;
                draft.wireDrag.dx = roundMm(snapToKicadGrid(rawDx, gridStep));
                draft.wireDrag.dy = roundMm(snapToKicadGrid(rawDy, gridStep));
                scheduleDraw(false);
                return true;
            }
            return false;
        },
        [graphRef, gridStepMmRef, scheduleDraw, screenToWorld, setSnapTarget, vpRef]
    );

    const onCadMouseUp = useCallback((): boolean => {
        return handleCadPointerUp(getPointerCtx());
    }, [getPointerCtx]);

    useEffect(() => {
        if (!isActive) return;
        const onKeyDown = (e: KeyboardEvent) => {
            // Escape ALWAYS works: closes dialog, cancels active wire/drag, switches back to Select, or clears selection
            if (e.key === 'Escape') {
                e.preventDefault();
                if (cancelActiveToolOrRoute()) return;
                selectRef(null);
                selectNet(null);
                setSelectedWire(null);
                setSelectedLabel(null);
                setSelectedProp(null);
                scheduleDraw(true);
                return;
            }

            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || labelDialog) return;

            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) handleRedo();
                else handleUndo();
                return;
            }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                handleRedo();
                return;
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;

            if (e.key === ' ' && draftRef.current.wireRoute) {
                e.preventDefault();
                draftRef.current.wireRoute.hvFirst = !draftRef.current.wireRoute.hvFirst;
                scheduleDraw(true);
                return;
            }
            if (e.key === 'Enter' && draftRef.current.wireRoute) {
                const pts = draftRef.current.wireRoute.points;
                draftRef.current = {};
                scheduleDraw(true);
                if (pts.length >= 2) {
                    void runInteractiveEdit({ action: 'add_wire_path', points: pts.map((p) => [p.x, p.y]) });
                }
                return;
            }
            if (e.key === 'Delete' || e.key === 'Backspace') {
                handleDeleteSelected();
                return;
            }
            const k = e.key.toLowerCase();
            if (k === 'v') setActiveTool('select');
            else if (k === 'w') setActiveTool('wire');
            else if (k === 'l') setActiveTool('label');
            else if (k === 'g') setActiveTool('global_label');
            else if (k === 'j') setActiveTool('junction');
            else if (k === 'q') setActiveTool('no_connect');
            else if (k === 'd') setActiveTool('delete');
            else if (k === 'r') handleRotateSelected();
            else if (k === 'x') handleMirrorSelected('x');
            else if (k === 'y') handleMirrorSelected('y');
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [
        cancelActiveToolOrRoute,
        handleDeleteSelected,
        handleMirrorSelected,
        handleRedo,
        handleRotateSelected,
        handleUndo,
        isActive,
        labelDialog,
        runInteractiveEdit,
        scheduleDraw,
        selectNet,
        selectRef,
        setActiveTool,
    ]);

    return {
        graphRef,
        activeTool,
        activeToolRef,
        setActiveTool,
        cancelActiveToolOrRoute,
        selectedWire,
        selectedWireRef,
        selectedLabel,
        selectedLabelRef,
        selectedProp,
        selectedPropRef,
        snapTargetRef,
        draftRef,
        undoCount,
        redoCount,
        canUndo: projectRoot && gitVcs.historyState ? Boolean(gitVcs.historyState.can_undo) : undoCount > 0,
        canRedo: projectRoot && gitVcs.historyState ? Boolean(gitVcs.historyState.can_redo) : redoCount > 0,
        gitHistoryState: gitVcs.historyState,
        statusToast,
        labelDialog,
        setLabelDialog,
        confirmLabelDialog,
        handleUndo,
        handleRedo,
        handleRotateSelected,
        handleMirrorSelected,
        handleDeleteSelected,
        runInteractiveEdit,
        onCadMouseDown,
        onCadMouseMove,
        onCadMouseUp,
    };
}
