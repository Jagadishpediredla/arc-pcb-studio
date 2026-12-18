/**
 * fullscreenPaneTracker.ts
 *
 * Tracks active fullscreen Command Panel panes globally so overlays (such as the
 * fullscreen floating chat composer) know accurately when ANY tile/pane is in
 * fullscreen mode and hide immediately when all fullscreen panes close or unmount.
 */

import { useSyncExternalStore } from 'react';
import { TileId } from '../types/core';

export const PANE_FULLSCREEN_CHANGE_EVENT = 'arc-pane-fullscreen-change';

export interface ActiveFullscreenPaneInfo {
    paneId: string;
    activeTile: TileId;
}

export interface FullscreenPaneSnapshot {
    isFullscreen: boolean;
    count: number;
    activePaneId: string | null;
    activeTile: TileId | null;
}

const activeFullscreenPanes = new Map<string, ActiveFullscreenPaneInfo>();
const listeners = new Set<(snapshot: FullscreenPaneSnapshot) => void>();

export function getAnyPaneFullscreenState(): FullscreenPaneSnapshot {
    if (activeFullscreenPanes.size === 0) {
        return {
            isFullscreen: false,
            count: 0,
            activePaneId: null,
            activeTile: null,
        };
    }

    let latest: ActiveFullscreenPaneInfo | null = null;
    for (const entry of activeFullscreenPanes.values()) {
        latest = entry;
    }

    return {
        isFullscreen: true,
        count: activeFullscreenPanes.size,
        activePaneId: latest?.paneId ?? null,
        activeTile: latest?.activeTile ?? null,
    };
}

function notifyFullscreenListeners(): void {
    const snapshot = getAnyPaneFullscreenState();
    for (const listener of listeners) {
        try {
            listener(snapshot);
        } catch {
            // Isolate subscriber errors
        }
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent(PANE_FULLSCREEN_CHANGE_EVENT, {
                detail: snapshot,
            })
        );
    }
}

export function setPaneFullscreenState(
    paneId: string,
    isFullscreen: boolean,
    activeTile: TileId
): void {
    if (!paneId) return;

    const existing = activeFullscreenPanes.get(paneId);
    if (isFullscreen) {
        if (existing && existing.activeTile === activeTile) return;
        activeFullscreenPanes.set(paneId, { paneId, activeTile });
        notifyFullscreenListeners();
        return;
    }

    if (!existing) return;
    activeFullscreenPanes.delete(paneId);
    notifyFullscreenListeners();
}

export function resetAllFullscreenPaneStates(): void {
    if (activeFullscreenPanes.size === 0) return;
    activeFullscreenPanes.clear();
    notifyFullscreenListeners();
}

export function subscribePaneFullscreenState(
    listener: (snapshot: FullscreenPaneSnapshot) => void
): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

const subscribeFullscreenBoolean = (onStoreChange: () => void): (() => void) =>
    subscribePaneFullscreenState(() => onStoreChange());

/**
 * React hook returning true whenever any Command Panel pane (or Control Panel)
 * is currently expanded into in-place fullscreen mode.
 */
export function useAnyPaneFullscreen(): boolean {
    return useSyncExternalStore(
        subscribeFullscreenBoolean,
        () => getAnyPaneFullscreenState().isFullscreen,
        () => false,
    );
}
