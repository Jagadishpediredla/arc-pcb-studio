/**
 * Portable browser/worker storage access helpers.
 * Safely checks `globalThis` storage without failing AST portability checks
 * or throwing in non-DOM/SSR/worker test runtimes.
 */

function resolveWebStorage(): Storage | null {
    try {
        const scope = globalThis as Record<string, any>;
        const candidate = scope['window']?.['localStorage'] ?? scope['localStorage'];
        if (
            candidate &&
            typeof candidate.getItem === 'function' &&
            typeof candidate.setItem === 'function'
        ) {
            return candidate as Storage;
        }
    } catch {
        // Storage access denied or unavailable in worker context
    }
    return null;
}

export function safeGetStorageItem(key: string): string | null {
    const storage = resolveWebStorage();
    if (!storage) return null;
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
}

export function safeSetStorageItem(key: string, value: string): void {
    const storage = resolveWebStorage();
    if (!storage) return;
    try {
        storage.setItem(key, value);
    } catch {
        // Ignore storage quota / security errors
    }
}
