/**
 * fullscreenChatPrefs.ts
 *
 * Zod-validated user preferences for the Command Panel fullscreen floating chat
 * composer overlay, its minimized corner state, and docked corner placement.
 */

import { z } from 'zod';
import { arcConfigManager } from './config/arcConfigManager';
import { useState, useEffect } from 'react';
import { getAnyPaneFullscreenState, subscribePaneFullscreenState } from './fullscreenPaneTracker';

export const FULLSCREEN_CHAT_ENABLED_KEY = 'arc_fullscreen_chat_overlay';
export const FULLSCREEN_CHAT_MINIMIZED_KEY = 'arc_fullscreen_chat_minimized';
export const FULLSCREEN_CHAT_EXPANDED_KEY = 'arc_fullscreen_chat_expanded';
export const FULLSCREEN_CHAT_CORNER_KEY = 'arc_fullscreen_chat_corner';

export const FULLSCREEN_CHAT_PREF_EVENT = 'arc-fullscreen-chat-pref-changed';
export const ARC_SETTINGS_UPDATED_EVENT = 'arc-settings-updated';

export const FullscreenChatCornerSchema = z.enum([
    'bottom-right',
    'bottom-left',
    'top-right',
    'top-left',
]);

export type FullscreenChatCorner = z.infer<typeof FullscreenChatCornerSchema>;

const StoredBoolSchema = z.enum(['true', 'false']);

function readBooleanStorage(key: string, defaultValue: boolean): boolean {
    if (typeof localStorage === 'undefined') return defaultValue;
    try {
        const raw = localStorage.getItem(key);
        if (raw === null) return defaultValue;
        const parsed = StoredBoolSchema.safeParse(raw.trim().toLowerCase());
        return parsed.success ? parsed.data === 'true' : defaultValue;
    } catch {
        return defaultValue;
    }
}

function writeStorage(key: string, value: string): void {
    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(key, value);
        } catch {
            // Storage quota / restricted context
        }
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent(ARC_SETTINGS_UPDATED_EVENT, {
                detail: { key, value },
            })
        );
    }
}

export function getFullscreenChatEnabled(): boolean {
    return readBooleanStorage(FULLSCREEN_CHAT_ENABLED_KEY, true);
}

export function setFullscreenChatEnabled(enabled: boolean): void {
    const validated = z.boolean().parse(enabled);
    arcConfigManager.set('appearance', 'fullscreen_chat', validated);
    writeStorage(FULLSCREEN_CHAT_ENABLED_KEY, validated ? 'true' : 'false');
}

export function getFullscreenChatMinimized(): boolean {
    return readBooleanStorage(FULLSCREEN_CHAT_MINIMIZED_KEY, false);
}

export function setFullscreenChatMinimized(minimized: boolean): void {
    const validated = z.boolean().parse(minimized);
    writeStorage(FULLSCREEN_CHAT_MINIMIZED_KEY, validated ? 'true' : 'false');
}

export function getFullscreenChatExpanded(): boolean {
    return readBooleanStorage(FULLSCREEN_CHAT_EXPANDED_KEY, false);
}

export function setFullscreenChatExpanded(expanded: boolean): void {
    const validated = z.boolean().parse(expanded);
    writeStorage(FULLSCREEN_CHAT_EXPANDED_KEY, validated ? 'true' : 'false');
}

export function getFullscreenChatCorner(): FullscreenChatCorner {
    if (typeof localStorage === 'undefined') return 'bottom-right';
    try {
        const raw = localStorage.getItem(FULLSCREEN_CHAT_CORNER_KEY);
        const parsed = FullscreenChatCornerSchema.safeParse(raw);
        return parsed.success ? parsed.data : 'bottom-right';
    } catch {
        return 'bottom-right';
    }
}

export function setFullscreenChatCorner(corner: FullscreenChatCorner): void {
    const validated = FullscreenChatCornerSchema.parse(corner);
    writeStorage(FULLSCREEN_CHAT_CORNER_KEY, validated);
}

export function subscribeFullscreenChatPrefs(callback: () => void): () => void {
    if (typeof window === 'undefined') return () => {};

    const handlePrefEvent = (e: Event) => {
        const key = (e as CustomEvent)?.detail?.key;
        if (
            !key ||
            key === FULLSCREEN_CHAT_ENABLED_KEY ||
            key === FULLSCREEN_CHAT_MINIMIZED_KEY ||
            key === FULLSCREEN_CHAT_EXPANDED_KEY ||
            key === FULLSCREEN_CHAT_CORNER_KEY
        ) {
            callback();
        }
    };

    const handleStorage = (e: StorageEvent) => {
        if (
            !e.key ||
            e.key === FULLSCREEN_CHAT_ENABLED_KEY ||
            e.key === FULLSCREEN_CHAT_MINIMIZED_KEY ||
            e.key === FULLSCREEN_CHAT_EXPANDED_KEY ||
            e.key === FULLSCREEN_CHAT_CORNER_KEY
        ) {
            callback();
        }
    };

    const handleConfigUpdated = () => callback();
    window.addEventListener(FULLSCREEN_CHAT_PREF_EVENT, handlePrefEvent);
    window.addEventListener(ARC_SETTINGS_UPDATED_EVENT, handlePrefEvent);
    window.addEventListener('arc-config-updated', handleConfigUpdated);
    window.addEventListener('storage', handleStorage);

    return () => {
        window.removeEventListener(FULLSCREEN_CHAT_PREF_EVENT, handlePrefEvent);
        window.removeEventListener(ARC_SETTINGS_UPDATED_EVENT, handlePrefEvent);
        window.removeEventListener('arc-config-updated', handleConfigUpdated);
        window.removeEventListener('storage', handleStorage);
    };
}

export function useIsFullscreenChatActive(): boolean {
    const [isActive, setIsActive] = useState<boolean>(() => {
        if (typeof window === 'undefined') return false;
        const paneFs = getAnyPaneFullscreenState().isFullscreen;
        const chatEnabled = getFullscreenChatEnabled();
        const chatMin = getFullscreenChatMinimized();
        return paneFs && chatEnabled && !chatMin;
    });

    useEffect(() => {
        const update = () => {
            const paneFs = getAnyPaneFullscreenState().isFullscreen;
            const chatEnabled = getFullscreenChatEnabled();
            const chatMin = getFullscreenChatMinimized();
            setIsActive(paneFs && chatEnabled && !chatMin);
        };
        const unsubPrefs = subscribeFullscreenChatPrefs(update);
        const unsubPane = subscribePaneFullscreenState(update);
        return () => {
            unsubPrefs();
            unsubPane();
        };
    }, []);

    return isActive;
}

/**
 * Universal System Policy:
 * In Command Panel fullscreen mode, whenever any panel, tool, or component mentions to chat
 * (`mention-to-ai` or `arc-open-chat`), automatically unminimize and show the floating chat composer
 * if it was minimized/hidden.
 */
if (typeof window !== 'undefined') {
    const handleMentionOrOpenChat = () => {
        try {
            if (getAnyPaneFullscreenState().isFullscreen && getFullscreenChatMinimized()) {
                setFullscreenChatMinimized(false);
            }
        } catch {}
    };

    window.addEventListener('mention-to-ai', handleMentionOrOpenChat, true);
    window.addEventListener('arc-open-chat', handleMentionOrOpenChat, true);
}

