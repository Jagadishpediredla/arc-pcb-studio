/**
 * Device Alias Store — Persistent Microcontroller Naming
 * 
 * Maps physical hardware identifiers (USB Serial Number, VID:PID, Port)
 * to human-readable custom nicknames (e.g. "ESP32 Drone Controller", "Weather Node").
 * 
 * Features:
 *  - Persistent across app restarts (in-memory cache + localStorage backing).
 *  - Remembers devices even if they are plugged into different USB ports.
 *  - Dispatches 'device-aliases-updated' CustomEvent on change for reactive UI updates.
 */

export interface DeviceHardwareInfo {
    port: string;
    serialNumber?: string;
    vendorId?: number;
    productId?: number;
    manufacturer?: string;
    boardName?: string;
}

const STORAGE_KEY = 'arc-device-aliases-v1';

// In-memory lookup maps for instant zero-latency access
const aliasByHwId = new Map<string, string>(); // hwFingerprint -> customName
const aliasByPort = new Map<string, string>(); // COM3 -> customName (fallback)

let isLoaded = false;

function computeHwFingerprint(info: Partial<DeviceHardwareInfo>): string | null {
    if (info.serialNumber && info.serialNumber.trim().length > 1) {
        return `sn:${info.serialNumber.trim().toLowerCase()}`;
    }
    if (info.vendorId !== undefined && info.productId !== undefined && info.vendorId > 0) {
        const vidHex = info.vendorId.toString(16).padStart(4, '0').toLowerCase();
        const pidHex = info.productId.toString(16).padStart(4, '0').toLowerCase();
        return `vidpid:${vidHex}:${pidHex}`;
    }
    return null;
}

function loadAliases(): void {
    if (isLoaded || typeof localStorage === 'undefined') return;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const data: Record<string, string> = JSON.parse(raw);
            for (const [key, name] of Object.entries(data)) {
                if (key.startsWith('sn:') || key.startsWith('vidpid:')) {
                    aliasByHwId.set(key, name);
                } else {
                    aliasByPort.set(key, name);
                }
            }
        }
    } catch (e) {
        console.warn('[DeviceAliasStore] Failed to load aliases:', e);
    }
    isLoaded = true;
}

function saveAliases(): void {
    if (typeof localStorage === 'undefined') return;
    try {
        const data: Record<string, string> = {};
        aliasByHwId.forEach((name, key) => { data[key] = name; });
        aliasByPort.forEach((name, port) => { data[port] = name; });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        window.dispatchEvent(new CustomEvent('device-aliases-updated'));
    } catch (e) {
        console.warn('[DeviceAliasStore] Failed to save aliases:', e);
    }
}

export const deviceAliasStore = {
    /**
     * Get explicitly set user nickname if one exists, otherwise null.
     */
    getCustomNickname(info: DeviceHardwareInfo): string | null {
        loadAliases();
        const hwId = computeHwFingerprint(info);
        if (hwId && aliasByHwId.has(hwId)) {
            return aliasByHwId.get(hwId)!;
        }
        if (info.port && aliasByPort.has(info.port)) {
            return aliasByPort.get(info.port)!;
        }
        return null;
    },

    /**
     * Get the human-friendly nickname for a device.
     * Falls back to clean boardName or port label if no custom nickname is assigned.
     */
    getNickname(info: DeviceHardwareInfo): string {
        const custom = this.getCustomNickname(info);
        if (custom) return custom;

        // Fallback to Board Name or Port (without duplicating port)
        if (info.boardName && info.boardName !== 'Unknown' && info.boardName !== 'Unknown Device') {
            return info.boardName.replace(/\s*\([Cc][Oo][Mm]\d+\)\s*$/, '').trim();
        }

        return info.port || '';
    },

    /**
     * Set a custom nickname for a hardware device.
     */
    setNickname(info: DeviceHardwareInfo, nickname: string): void {
        loadAliases();
        const trimmed = nickname.trim();
        const hwId = computeHwFingerprint(info);

        if (!trimmed) {
            // Delete alias if empty string
            if (hwId) aliasByHwId.delete(hwId);
            if (info.port) aliasByPort.delete(info.port);
        } else {
            if (hwId) {
                aliasByHwId.set(hwId, trimmed);
            }
            if (info.port) {
                aliasByPort.set(info.port, trimmed);
            }
        }

        saveAliases();
    },

    /**
     * Check if a custom alias exists for a device.
     */
    hasCustomNickname(info: DeviceHardwareInfo): boolean {
        loadAliases();
        const hwId = computeHwFingerprint(info);
        if (hwId && aliasByHwId.has(hwId)) return true;
        if (info.port && aliasByPort.has(info.port)) return true;
        return false;
    },

    /**
     * Remove custom nickname.
     */
    removeNickname(info: DeviceHardwareInfo): void {
        this.setNickname(info, '');
    }
};
