/**
 * permissionManager.ts — Unified App Permission & Access Control System
 *
 * Replaces intrusive raw OS/browser permission prompts with custom Arc IDE dark-themed
 * dialogs. Manages permissions for Microphone (Voice/Audio), Camera, Notifications,
 * Serial/Hardware Links, and Clipboard access.
 */

export type AppPermissionType = 'microphone' | 'camera' | 'notifications' | 'serial' | 'clipboard';

export interface PermissionDetails {
    type: AppPermissionType;
    title: string;
    description: string;
    icon: string;
    actionLabel?: string;
}

export type PermissionState = 'granted' | 'denied' | 'prompt';

interface StoredPermissionRecord {
    state: PermissionState;
    timestamp: number;
}

const STORAGE_KEY = 'arc_app_permissions';

const PERMISSION_CONFIG: Record<AppPermissionType, PermissionDetails> = {
    microphone: {
        type: 'microphone',
        title: 'Microphone Access',
        description: 'Required for voice dictation, live audio reasoning, and speech interaction with the assistant.',
        icon: 'mic',
        actionLabel: 'Allow Microphone'
    },
    camera: {
        type: 'camera',
        title: 'Camera Access',
        description: 'Required for video input and visual hardware board inspection.',
        icon: 'videocam',
        actionLabel: 'Allow Camera'
    },
    notifications: {
        type: 'notifications',
        title: 'System Notifications',
        description: 'Sends real-time alerts for background compilation, firmware flash, and agent tasks.',
        icon: 'notifications',
        actionLabel: 'Enable Notifications'
    },
    serial: {
        type: 'serial',
        title: 'Hardware Link Access',
        description: 'Direct communication with connected microcontrollers, ST-Link probes, and USB serial ports.',
        icon: 'developer_board',
        actionLabel: 'Allow Hardware Link'
    },
    clipboard: {
        type: 'clipboard',
        title: 'Clipboard Access',
        description: 'Allows reading code blocks and pasting technical schematics into the workspace.',
        icon: 'content_paste',
        actionLabel: 'Allow Clipboard'
    }
};

class PermissionManager {
    private cache: Map<AppPermissionType, PermissionState> = new Map();
    private activeRequests: Map<string, (allowed: boolean) => void> = new Map();

    constructor() {
        this.loadStoredPermissions();
    }

    private loadStoredPermissions(): void {
        if (typeof localStorage === 'undefined') return;
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed: Record<string, StoredPermissionRecord> = JSON.parse(raw);
                Object.entries(parsed).forEach(([key, rec]) => {
                    if (rec && (rec.state === 'granted' || rec.state === 'denied')) {
                        this.cache.set(key as AppPermissionType, rec.state);
                    }
                });
            }
        } catch (_) {}
    }

    private savePermission(type: AppPermissionType, state: PermissionState): void {
        this.cache.set(type, state);
        if (typeof localStorage === 'undefined') return;
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            const current: Record<string, StoredPermissionRecord> = raw ? JSON.parse(raw) : {};
            current[type] = { state, timestamp: Date.now() };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
        } catch (_) {}
    }

    /**
     * Checks current permission state without triggering a modal.
     */
    public async checkPermission(type: AppPermissionType): Promise<PermissionState> {
        // 1. Check in-memory/localStorage cache
        const cached = this.cache.get(type);
        if (cached) return cached;

        // 2. Query browser Permissions API if available
        if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
            try {
                const qName = (type === 'microphone' || type === 'camera' || type === 'notifications')
                    ? type as any
                    : null;
                if (qName) {
                    const result = await navigator.permissions.query({ name: qName });
                    if (result.state === 'granted') {
                        this.cache.set(type, 'granted');
                        return 'granted';
                    }
                    if (result.state === 'denied') {
                        this.cache.set(type, 'denied');
                        return 'denied';
                    }
                }
            } catch (_) {}
        }

        return 'prompt';
    }

    /**
     * High-level permission request. If already granted, returns true immediately (0ms).
     * If prompt needed, opens custom Arc IDE modal and resolves with user choice.
     */
    public async requestPermission(type: AppPermissionType, override?: Partial<PermissionDetails>): Promise<boolean> {
        const state = await this.checkPermission(type);
        if (state === 'granted') return true;

        const details: PermissionDetails = {
            ...PERMISSION_CONFIG[type],
            ...(override || {})
        };

        return new Promise<boolean>((resolve) => {
            const requestId = `perm-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

            this.activeRequests.set(requestId, (allowed: boolean) => {
                this.savePermission(type, allowed ? 'granted' : 'denied');
                this.activeRequests.delete(requestId);
                resolve(allowed);
            });

            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-open-permission-modal', {
                    detail: {
                        requestId,
                        details
                    }
                }));
            } else {
                resolve(false);
            }
        });
    }

    /**
     * Resolves an open modal request
     */
    public resolveRequest(requestId: string, allowed: boolean): void {
        const handler = this.activeRequests.get(requestId);
        if (handler) {
            handler(allowed);
        }
    }

    public grant(type: AppPermissionType): void {
        this.savePermission(type, 'granted');
    }

    public revoke(type: AppPermissionType): void {
        this.savePermission(type, 'denied');
    }

    public resetAll(): void {
        this.cache.clear();
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(STORAGE_KEY);
        }
    }
}

export const permissionManager = new PermissionManager();
