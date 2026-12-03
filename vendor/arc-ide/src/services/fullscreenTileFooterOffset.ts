/**
 * fullscreenTileFooterOffset.ts
 *
 * Computes the upward clearance offset (in pixels above the base 20px bottom inset)
 * for the fullscreen floating chat box so it never overlaps or merges into pinned
 * bottom footers rendered by specific Command Panel tiles:
 *   - `circuit`  : EcadStatusBar (32px)
 *   - `office`   : GenOffice Docs / Sheets / Slides status bar (24px) + Sheets tab bar
 *   - `terminal` : SerialInputBar when Serial Monitor tab is active (~49px)
 *   - `search`   : Ripgrep metrics footer when search results are visible (~27px)
 *
 * Rendering optimization:
 *   - Non-footer tiles short-circuit to 0px immediately with zero DOM queries or observers.
 *   - Footer-capable tiles use an instant baseline fallback to prevent first-paint jump,
 *     then refine via rAF-coalesced rect reads + ResizeObserver on detected footer nodes only.
 */

import { useEffect, useState } from 'react';
import type { TileId } from '../types/core';
import {
    getAnyPaneFullscreenState,
    subscribePaneFullscreenState,
    type FullscreenPaneSnapshot,
} from './fullscreenPaneTracker';

export const BASE_FLOATING_CHAT_BOTTOM_PX = 20;
export const TILE_FOOTER_CLEARANCE_GAP_PX = 12;
const DEFAULT_FULLSCREEN_PANE_INSET_PX = 10;

/** Command Panel tiles that can render a pinned bottom footer inside the fullscreen pane. */
export const FOOTER_CAPABLE_TILES: ReadonlySet<TileId> = new Set<TileId>([
    'circuit',
    'office',
    'terminal',
    'search',
]);

/**
 * Immediate baseline footer height (px) for tiles whose footer is always mounted,
 * preventing any single-frame overlap flash before ResizeObserver/rAF measurement runs.
 */
const BASELINE_TILE_FOOTER_HEIGHT_PX: Partial<Record<TileId, number>> = {
    circuit: 32,
    office: 24,
};

const FOOTER_SELECTOR = '[data-tile-footer="true"], footer.status-bar, [data-u-comp="sheet-bar"]';

export function getBaselineTileFooterOffsetPx(tile: TileId | null): number {
    if (!tile) return 0;
    const baseHeight = BASELINE_TILE_FOOTER_HEIGHT_PX[tile] ?? 0;
    if (baseHeight <= 0) return 0;
    return Math.max(
        0,
        DEFAULT_FULLSCREEN_PANE_INSET_PX + baseHeight + TILE_FOOTER_CLEARANCE_GAP_PX - BASE_FLOATING_CHAT_BOTTOM_PX
    );
}

function resolveFullscreenPaneElement(activePaneId: string | null): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    if (activePaneId) {
        const byId = document.querySelector<HTMLElement>(`[data-pane-id="${activePaneId}"][data-pane-fullscreen="true"]`);
        if (byId) return byId;
    }
    return document.querySelector<HTMLElement>('[data-pane-fullscreen="true"]');
}

export function measureFullscreenTileFooterOffsetPx(
    snapshot: FullscreenPaneSnapshot
): { offsetPx: number; footerNodes: HTMLElement[] } {
    if (!snapshot.isFullscreen || !snapshot.activeTile || !FOOTER_CAPABLE_TILES.has(snapshot.activeTile)) {
        return { offsetPx: 0, footerNodes: [] };
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return { offsetPx: getBaselineTileFooterOffsetPx(snapshot.activeTile), footerNodes: [] };
    }

    const paneEl = resolveFullscreenPaneElement(snapshot.activePaneId);
    if (!paneEl) {
        return { offsetPx: getBaselineTileFooterOffsetPx(snapshot.activeTile), footerNodes: [] };
    }

    const paneRect = paneEl.getBoundingClientRect();
    if (paneRect.height <= 0) {
        return { offsetPx: getBaselineTileFooterOffsetPx(snapshot.activeTile), footerNodes: [] };
    }

    const candidates = paneEl.querySelectorAll<HTMLElement>(FOOTER_SELECTOR);
    const footerNodes: HTMLElement[] = [];
    let highestFooterTop = Infinity;

    for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i]!;
        const rect = el.getBoundingClientRect();
        if (rect.height < 12 || rect.width <= 0) continue;
        // Only count bars docked in the bottom band of the active fullscreen pane
        const distFromPaneBottom = paneRect.bottom - rect.bottom;
        const heightAbovePaneBottom = paneRect.bottom - rect.top;
        if (distFromPaneBottom < -4 || distFromPaneBottom > 72 || heightAbovePaneBottom > 120) continue;
        footerNodes.push(el);
        if (rect.top < highestFooterTop) {
            highestFooterTop = rect.top;
        }
    }

    if (!Number.isFinite(highestFooterTop)) {
        // Footer is currently not rendered (e.g. Terminal shell tab, empty Search, Office home)
        return { offsetPx: 0, footerNodes: [] };
    }

    const footerTopFromViewportBottom = window.innerHeight - highestFooterTop;
    const desiredChatBottom = Math.round(footerTopFromViewportBottom + TILE_FOOTER_CLEARANCE_GAP_PX);
    const offsetPx = Math.max(0, desiredChatBottom - BASE_FLOATING_CHAT_BOTTOM_PX);
    return { offsetPx, footerNodes };
}

/**
 * Returns the exact GPU-translatable upward offset (px) to keep the fullscreen floating
 * chat pill and expanded composer cleanly separated from any active tile footer.
 */
export function useFullscreenTileFooterOffset(isEnabled: boolean): number {
    const [snapshot, setSnapshot] = useState<FullscreenPaneSnapshot>(() => getAnyPaneFullscreenState());
    const [offsetPx, setOffsetPx] = useState<number>(() =>
        isEnabled ? getBaselineTileFooterOffsetPx(getAnyPaneFullscreenState().activeTile) : 0
    );

    useEffect(() => {
        if (!isEnabled) return;
        setSnapshot(getAnyPaneFullscreenState());
        return subscribePaneFullscreenState((next) => {
            setSnapshot(next);
        });
    }, [isEnabled]);

    useEffect(() => {
        if (!isEnabled || !snapshot.isFullscreen || !snapshot.activeTile || !FOOTER_CAPABLE_TILES.has(snapshot.activeTile)) {
            setOffsetPx((prev) => (prev === 0 ? prev : 0));
            return;
        }

        const baseline = getBaselineTileFooterOffsetPx(snapshot.activeTile);
        if (baseline > 0) {
            setOffsetPx((prev) => (prev === 0 ? baseline : prev));
        }

        let rafId = 0;
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        let ro: ResizeObserver | null = null;
        let mo: MutationObserver | null = null;
        let observedNodes = new Set<HTMLElement>();

        const runMeasure = () => {
            rafId = 0;
            const { offsetPx: nextOffset, footerNodes } = measureFullscreenTileFooterOffsetPx(snapshot);
            setOffsetPx((prev) => (prev === nextOffset ? prev : nextOffset));

            if (ro) {
                const nextSet = new Set(footerNodes);
                for (const oldNode of observedNodes) {
                    if (!nextSet.has(oldNode)) ro.unobserve(oldNode);
                }
                for (const newNode of nextSet) {
                    if (!observedNodes.has(newNode)) ro.observe(newNode);
                }
                observedNodes = nextSet;
            }
        };

        const scheduleMeasure = () => {
            if (!rafId) {
                rafId = requestAnimationFrame(runMeasure);
            }
        };

        const scheduleDebouncedMeasure = () => {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                scheduleMeasure();
            }, 90);
        };

        if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(scheduleMeasure);
        }

        runMeasure();

        // Circuit always renders EcadStatusBar (tracked directly via ResizeObserver only — zero DOM churn).
        // Conditional-footer tiles (terminal, search, office) watch only structural/visibility mutations
        // affecting footer nodes with 90ms debounce so terminal streaming or typing causes zero layout thrash.
        const needsConditionalObserver = snapshot.activeTile !== 'circuit';
        const paneEl = needsConditionalObserver ? resolveFullscreenPaneElement(snapshot.activePaneId) : null;
        if (paneEl && typeof MutationObserver !== 'undefined') {
            const isFooterRelevant = (node: Node): boolean => {
                if (!(node instanceof HTMLElement)) return false;
                if (node.matches(FOOTER_SELECTOR)) return true;
                return node.childElementCount > 0 && Boolean(node.querySelector(FOOTER_SELECTOR));
            };

            mo = new MutationObserver((records) => {
                for (let i = 0; i < records.length; i++) {
                    const rec = records[i]!;
                    if (rec.type === 'attributes') {
                        if (isFooterRelevant(rec.target)) {
                            scheduleDebouncedMeasure();
                            return;
                        }
                    } else if (rec.type === 'childList') {
                        for (let j = 0; j < rec.addedNodes.length; j++) {
                            if (isFooterRelevant(rec.addedNodes[j]!)) {
                                scheduleDebouncedMeasure();
                                return;
                            }
                        }
                        for (let j = 0; j < rec.removedNodes.length; j++) {
                            if (isFooterRelevant(rec.removedNodes[j]!)) {
                                scheduleDebouncedMeasure();
                                return;
                            }
                        }
                    }
                }
            });
            mo.observe(paneEl, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'data-tile-footer'],
            });
        }

        window.addEventListener('resize', scheduleMeasure, { passive: true });

        return () => {
            if (rafId) cancelAnimationFrame(rafId);
            if (debounceTimer) clearTimeout(debounceTimer);
            ro?.disconnect();
            mo?.disconnect();
            window.removeEventListener('resize', scheduleMeasure);
        };
    }, [isEnabled, snapshot.isFullscreen, snapshot.activePaneId, snapshot.activeTile]);

    return offsetPx;
}
