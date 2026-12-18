/**
 * floatingChatPositionTracker.ts
 *
 * Tracks the live layout metrics (visibility, measured height, dynamic bottom offset)
 * of the fullscreen floating chat overlay across Arc IDE. Provides real-time synchronization
 * so view docks (McadBottomDock, Pcb2DViewer, Pcb3DViewer, SchematicViewer) are always
 * positioned relative to the chat with a sleek margin and never obscured behind it.
 */

import { useState, useEffect } from 'react';
import { getFullscreenChatMinimized, subscribeFullscreenChatPrefs } from './fullscreenChatPrefs';
import { getAnyPaneFullscreenState, subscribePaneFullscreenState } from './fullscreenPaneTracker';

export interface FloatingChatMetrics {
    isVisible: boolean;
    height: number;
    bottomOffsetPx: number;
}

export const DEFAULT_DOCK_BOTTOM_PX = 12;
export const DEFAULT_CHAT_COMPACT_HEIGHT_PX = 154;
export const CHAT_DOCK_GAP_PX = 14;

let currentMetrics: FloatingChatMetrics = {
    isVisible: false,
    height: 0,
    bottomOffsetPx: DEFAULT_DOCK_BOTTOM_PX,
};

const listeners = new Set<(metrics: FloatingChatMetrics) => void>();

function applyCssVariable(offsetPx: number, isVisible: boolean): void {
    if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty('--arc-floating-chat-bottom-offset', `${offsetPx}px`);
        document.documentElement.style.setProperty('--arc-floating-chat-visible', isVisible ? '1' : '0');
    }
}

export function setFloatingChatLayoutMetrics(update: { isVisible: boolean; height?: number }): void {
    const isVisible = update.isVisible;
    const height = update.height ?? (isVisible ? DEFAULT_CHAT_COMPACT_HEIGHT_PX : 0);
    const bottomOffsetPx = isVisible
        ? Math.max(DEFAULT_DOCK_BOTTOM_PX, height + 10 + CHAT_DOCK_GAP_PX)
        : DEFAULT_DOCK_BOTTOM_PX;

    currentMetrics = {
        isVisible,
        height,
        bottomOffsetPx,
    };

    applyCssVariable(bottomOffsetPx, isVisible);

    for (const listener of listeners) {
        try {
            listener(currentMetrics);
        } catch {
            // Isolate listener error
        }
    }
}

export function getFloatingChatLayoutMetrics(): FloatingChatMetrics {
    return currentMetrics;
}

export function subscribeFloatingChatLayoutMetrics(callback: (metrics: FloatingChatMetrics) => void): () => void {
    listeners.add(callback);
    return () => {
        listeners.delete(callback);
    };
}

export function useFloatingChatDockOffset(): {
    isChatActive: boolean;
    bottomOffsetPx: number;
} {
    const [metrics, setMetrics] = useState<FloatingChatMetrics>(() => {
        if (typeof window === 'undefined') {
            return currentMetrics;
        }
        const paneFs = getAnyPaneFullscreenState().isFullscreen;
        const isMin = getFullscreenChatMinimized();
        const active = paneFs && !isMin;
        return {
            isVisible: active,
            height: active ? (currentMetrics.height || DEFAULT_CHAT_COMPACT_HEIGHT_PX) : 0,
            bottomOffsetPx: active
                ? (currentMetrics.bottomOffsetPx > DEFAULT_DOCK_BOTTOM_PX
                      ? currentMetrics.bottomOffsetPx
                      : DEFAULT_CHAT_COMPACT_HEIGHT_PX + 10 + CHAT_DOCK_GAP_PX)
                : DEFAULT_DOCK_BOTTOM_PX,
        };
    });

    useEffect(() => {
        const updateFromState = () => {
            const paneFs = getAnyPaneFullscreenState().isFullscreen;
            const isMin = getFullscreenChatMinimized();
            const active = paneFs && !isMin;
            if (!active) {
                setMetrics({
                    isVisible: false,
                    height: 0,
                    bottomOffsetPx: DEFAULT_DOCK_BOTTOM_PX,
                });
                applyCssVariable(DEFAULT_DOCK_BOTTOM_PX, false);
            } else {
                const h = currentMetrics.height > 0 ? currentMetrics.height : DEFAULT_CHAT_COMPACT_HEIGHT_PX;
                const offset = Math.max(DEFAULT_DOCK_BOTTOM_PX, h + 10 + CHAT_DOCK_GAP_PX);
                setMetrics({
                    isVisible: true,
                    height: h,
                    bottomOffsetPx: offset,
                });
                applyCssVariable(offset, true);
            }
        };

        const unsubMetrics = subscribeFloatingChatLayoutMetrics((m) => {
            setMetrics(m);
        });
        const unsubPrefs = subscribeFullscreenChatPrefs(updateFromState);
        const unsubPane = subscribePaneFullscreenState(updateFromState);

        return () => {
            unsubMetrics();
            unsubPrefs();
            unsubPane();
        };
    }, []);

    return {
        isChatActive: metrics.isVisible,
        bottomOffsetPx: metrics.bottomOffsetPx,
    };
}
