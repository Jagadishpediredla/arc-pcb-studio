/**
 * LogStore.ts — High-Performance Log Management
 * 
 * This store decouples log updates from the React render cycle.
 * Instead of storing logs in App.tsx (which forces full-IDE re-renders),
 * logs are stored here and components 'subscribe' only to what they need.
 */

import { redactSecrets } from '../utils/security';

type LogType = 'system' | 'serial' | 'terminal' | 'error';

interface LogEntry {
    type: LogType;
    message: string;
    timestamp: number;
}

class LogStoreClass {
    private logs: Record<LogType, LogEntry[]> = {
        system: [],
        serial: [],
        terminal: [],
        error: []
    };
    private versions: Record<LogType, number> = {
        system: 0,
        serial: 0,
        terminal: 0,
        error: 0
    };
    private snapshots: Record<LogType, { version: number; data: LogEntry[] }> = {
        system: { version: -1, data: [] },
        serial: { version: -1, data: [] },
        terminal: { version: -1, data: [] },
        error: { version: -1, data: [] }
    };
    private allSnapshot: { versionSum: number; data: LogEntry[] } = {
        versionSum: -1,
        data: []
    };
    private readonly MAX_LOGS = 1000;
    private listeners: Set<() => void> = new Set();

    /**
     * Adds a new log entry.
     * High-speed O(1) bounded append without wasteful intermediate array cloning.
     */
    add(message: string, type: LogType = 'system') {
        const entry: LogEntry = {
            type,
            message: redactSecrets(message),
            timestamp: Date.now()
        };

        const target = this.logs[type];
        target.push(entry);

        // Keep memory footprint bounded in-place
        if (target.length > this.MAX_LOGS + 100) {
            target.splice(0, target.length - this.MAX_LOGS);
        }

        this.versions[type]++;
        this.notify();
    }

    /**
     * Returns a snapshot of current logs with referential caching for useSyncExternalStore.
     */
    getLogs(type?: LogType): LogEntry[] {
        if (!type) {
            const versionSum =
                this.versions.system +
                this.versions.serial +
                this.versions.terminal +
                this.versions.error;
            if (this.allSnapshot.versionSum === versionSum) {
                return this.allSnapshot.data;
            }
            const combined = Object.values(this.logs)
                .flat()
                .sort((a, b) => a.timestamp - b.timestamp);
            this.allSnapshot = { versionSum, data: combined };
            return combined;
        }

        const currentVer = this.versions[type];
        const cached = this.snapshots[type];

        if (cached.version === currentVer) {
            return cached.data;
        }

        // Generate and cache new snapshot reference only when accessed
        const freshData = [...this.logs[type]];
        this.snapshots[type] = { version: currentVer, data: freshData };
        return freshData;
    }

    /**
     * Clear all logs.
     */
    clear() {
        this.logs = { system: [], serial: [], terminal: [], error: [] };
        this.versions = { system: this.versions.system + 1, serial: this.versions.serial + 1, terminal: this.versions.terminal + 1, error: this.versions.error + 1 };
        this.notify();
    }

    /**
     * Clear logs for a specific category.
     */
    clearType(type: LogType) {
        this.logs[type] = [];
        this.versions[type]++;
        this.notify();
    }

    // --- Subscription Logic ---
    subscribe(listener: () => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notifyTimeout: number | null = null;

    private notify() {
        if (this.notifyTimeout !== null) return;
        
        this.notifyTimeout = requestAnimationFrame(() => {
            this.notifyTimeout = null;
            if (this.listeners.size === 0) return;
            this.listeners.forEach(l => l());
        });
    }
}

export const logStore = new LogStoreClass();

// Helper hook for React components
import { useSyncExternalStore, useMemo } from 'react';

const subscribeLogStore = (listener: () => void) => logStore.subscribe(listener);

export function useLogs(type?: LogType) {
    const getSnapshot = useMemo(() => {
        // Return a stable function reference for the specific type
        return () => logStore.getLogs(type);
    }, [type]);

    return useSyncExternalStore(
        subscribeLogStore,
        getSnapshot
    );
}
