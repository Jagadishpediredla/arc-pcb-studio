import { useEffect, useRef } from 'react';
import type { TileId } from '../types/core';
import {
    BOOT_CRITICAL_PATH_DELAY_MS,
    getSimpleFastPreMountOrder,
    startIdleTilePreloadBurst,
    type TilePreloadContext,
} from '../services/workspace/tilePreloadRegistry';

/** Reserve startup frames & IPC for restored active tile and last opened chat before pre-mounting hidden tabs. */
export const SAFE_PREMOUNT_BOOT_DELAY_MS = BOOT_CRITICAL_PATH_DELAY_MS;
/** Breather between individual hidden tile mounts so UI typing/scrolling stays fluid. */
export const SAFE_PREMOUNT_STEP_INTERVAL_MS = 160;

export interface SafeTilePreMountOptions {
    bootDelayMs?: number;
    stepIntervalMs?: number;
}

/**
 * Prefetches local workspace chunks and warms native caches after startup settles.
 */
export function useWorkspaceTileBurst(context: TilePreloadContext): void {
    const { projectPath, boardFqbn, ecadCandidatePath, activeTiles } = context;
    const activeTilesRef = useRef(activeTiles);
    activeTilesRef.current = activeTiles;

    useEffect(() => {
        return startIdleTilePreloadBurst({
            projectPath,
            boardFqbn,
            ecadCandidatePath,
            activeTiles: activeTilesRef.current,
        });
    }, [projectPath, boardFqbn, ecadCandidatePath]);
}

/**
 * Pane-level safe background pre-mount hook:
 * After the initial launch window settles, stagger-mounts lightweight zero-side-effect
 * tiles (`tools`, `hardware`, `tasks`, `source-control`, `search`, `knowledge`,
 * `command-center`, `debugger`, `control`) one per idle frame inside hidden virtualized
 * PaneTileSlots so first click is instant without affecting last chat or active tile boot.
 */
export function useSafeTilePreMount(
    tiles: readonly TileId[],
    mountedTiles: ReadonlySet<TileId>,
    markTileMounted: (tileId: TileId) => void,
    options?: SafeTilePreMountOptions
): void {
    const mountedTilesRef = useRef(mountedTiles);
    mountedTilesRef.current = mountedTiles;
    const hasBootSettledRef = useRef(false);

    const bootDelayMs = options?.bootDelayMs ?? SAFE_PREMOUNT_BOOT_DELAY_MS;
    const stepIntervalMs = options?.stepIntervalMs ?? SAFE_PREMOUNT_STEP_INTERVAL_MS;

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const initialQueue = getSimpleFastPreMountOrder(tiles, mountedTilesRef.current);
        if (initialQueue.length === 0) return;

        let cancelled = false;
        let idx = 0;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        let idleId: number | null = null;
        const rIC = (window as any).requestIdleCallback as
            | ((cb: () => void, opts?: { timeout?: number }) => number)
            | undefined;
        const cIC = (window as any).cancelIdleCallback as ((id: number) => void) | undefined;

        const scheduleIdleStep = () => {
            if (cancelled) return;
            if (typeof rIC === 'function') {
                idleId = rIC(step, { timeout: 1200 });
            } else {
                timerId = setTimeout(step, stepIntervalMs);
            }
        };

        const step = () => {
            if (cancelled) return;
            hasBootSettledRef.current = true;
            while (idx < initialQueue.length) {
                const nextTile = initialQueue[idx++];
                if (!mountedTilesRef.current.has(nextTile)) {
                    markTileMounted(nextTile);
                    break;
                }
            }
            if (idx < initialQueue.length) {
                timerId = setTimeout(scheduleIdleStep, stepIntervalMs);
            }
        };

        const initialWait = hasBootSettledRef.current ? stepIntervalMs : bootDelayMs;
        timerId = setTimeout(scheduleIdleStep, initialWait);

        return () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            if (idleId !== null && typeof cIC === 'function') cIC(idleId);
        };
    }, [tiles, markTileMounted, bootDelayMs, stepIntervalMs]);
}
