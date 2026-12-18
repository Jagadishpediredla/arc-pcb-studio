import { useCallback, useEffect, useRef, useState } from 'react';
import type { Pcb3dFootprintMove } from './pcb3dPlacementEngine';

export interface PlacementHistoryEntry {
    before: Pcb3dFootprintMove[];
    after: Pcb3dFootprintMove[];
}

export interface UsePcb3dPlacementHistoryParams {
    pcbPath: string | null | undefined;
    applyMoves: (moves: readonly Pcb3dFootprintMove[], immediateDiskFlush?: boolean) => void;
    onClearGuides?: () => void;
    maxDepth?: number;
}

function samePose(a: Pcb3dFootprintMove, b: Pcb3dFootprintMove): boolean {
    return (
        Math.abs(a.x - b.x) < 1e-4 &&
        Math.abs(a.y - b.y) < 1e-4 &&
        Math.abs(a.rotation - b.rotation) < 1e-3 &&
        (a.side ?? 'top') === (b.side ?? 'top')
    );
}

/**
 * Isolated Undo/Redo history stack with keyboard-nudge gesture coalescing
 * for interactive 3D PCB footprint placement, rotation, alignment, side-flip,
 * and anti-collision cascade neighbor moves.
 */
export function usePcb3dPlacementHistory({
    pcbPath,
    applyMoves,
    onClearGuides,
    maxDepth = 80,
}: UsePcb3dPlacementHistoryParams) {
    const undoStackRef = useRef<PlacementHistoryEntry[]>([]);
    const redoStackRef = useRef<PlacementHistoryEntry[]>([]);
    const lastNudgeHistoryMsRef = useRef(0);
    const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

    const syncHistoryCounts = useCallback(() => {
        setHistoryCounts({
            undo: undoStackRef.current.length,
            redo: redoStackRef.current.length,
        });
    }, []);

    useEffect(() => {
        undoStackRef.current = [];
        redoStackRef.current = [];
        lastNudgeHistoryMsRef.current = 0;
        setHistoryCounts({ undo: 0, redo: 0 });
    }, [pcbPath]);

    const recordPlacementHistory = useCallback(
        (
            before: readonly Pcb3dFootprintMove[],
            after: readonly Pcb3dFootprintMove[],
            options?: { coalesceKeyNudge?: boolean }
        ) => {
            if (before.length === 0 || after.length === 0) return;
            const beforeByRef = new Map<string, Pcb3dFootprintMove>();
            for (const b of before) beforeByRef.set(b.reference.trim().toUpperCase(), b);

            let changed = false;
            for (const a of after) {
                const b = beforeByRef.get(a.reference.trim().toUpperCase());
                if (!b || !samePose(a, b)) {
                    changed = true;
                    break;
                }
            }
            if (!changed) return;

            const now = Date.now();
            const stack = undoStackRef.current;
            if (options?.coalesceKeyNudge && stack.length > 0 && now - lastNudgeHistoryMsRef.current < 450) {
                const top = stack[stack.length - 1]!;
                const sameRefs =
                    top.after.length === after.length &&
                    top.after.every(
                        (m, idx) =>
                            m.reference.trim().toUpperCase() ===
                            after[idx]?.reference.trim().toUpperCase()
                    );
                if (sameRefs) {
                    top.after = after.map((m) => ({ ...m }));
                    lastNudgeHistoryMsRef.current = now;
                    redoStackRef.current = [];
                    syncHistoryCounts();
                    return;
                }
            }

            stack.push({
                before: before.map((m) => ({ ...m })),
                after: after.map((m) => ({ ...m })),
            });
            if (stack.length > maxDepth) stack.shift();
            redoStackRef.current = [];
            lastNudgeHistoryMsRef.current = options?.coalesceKeyNudge ? now : 0;
            syncHistoryCounts();
        },
        [maxDepth, syncHistoryCounts]
    );

    const handleUndo = useCallback(() => {
        const entry = undoStackRef.current.pop();
        if (!entry) return;
        redoStackRef.current.push(entry);
        syncHistoryCounts();
        onClearGuides?.();
        applyMoves(entry.before, true);
    }, [applyMoves, onClearGuides, syncHistoryCounts]);

    const handleRedo = useCallback(() => {
        const entry = redoStackRef.current.pop();
        if (!entry) return;
        undoStackRef.current.push(entry);
        syncHistoryCounts();
        onClearGuides?.();
        applyMoves(entry.after, true);
    }, [applyMoves, onClearGuides, syncHistoryCounts]);

    return {
        undoStackRef,
        redoStackRef,
        canUndo: historyCounts.undo > 0,
        canRedo: historyCounts.redo > 0,
        recordPlacementHistory,
        handleUndo,
        handleRedo,
    };
}
