/**
 * workspaceStorage.ts — Centralized, guarded client storage gateway.
 * Replaces ad-hoc try/catch localStorage JSON parsing across stores & hooks.
 */

export function isStorageQuotaError(err: unknown): boolean {
    const e = err as { name?: string; code?: number } | null;
    return Boolean(e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014));
}

export function readStorageString(key: string, fallback = ''): string {
    if (typeof localStorage === 'undefined') return fallback;
    try {
        const val = localStorage.getItem(key);
        return val !== null ? val : fallback;
    } catch {
        return fallback;
    }
}

export function writeStorageString(key: string, value: string): boolean {
    if (typeof localStorage === 'undefined') return false;
    try {
        localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

export function readStorageBool(key: string, fallback: boolean): boolean {
    if (typeof localStorage === 'undefined') return fallback;
    try {
        const val = localStorage.getItem(key);
        if (val === null) return fallback;
        return val === 'true';
    } catch {
        return fallback;
    }
}

export function writeStorageBool(key: string, value: boolean): boolean {
    return writeStorageString(key, value ? 'true' : 'false');
}

export function readStorageJson<T>(key: string, fallback: T): T {
    if (typeof localStorage === 'undefined') return fallback;
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

export function writeStorageJson<T>(
    key: string,
    value: T,
    onQuotaExceeded?: () => T | null
): boolean {
    if (typeof localStorage === 'undefined') return false;
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch (err) {
        if (isStorageQuotaError(err) && onQuotaExceeded) {
            const slim = onQuotaExceeded();
            if (slim !== null) {
                try {
                    localStorage.setItem(key, JSON.stringify(slim));
                    return true;
                } catch {
                    removeStorageKeys(key);
                    return false;
                }
            }
            removeStorageKeys(key);
        }
        return false;
    }
}

export function removeStorageKeys(...keys: string[]): void {
    if (typeof localStorage === 'undefined') return;
    for (const key of keys) {
        try {
            localStorage.removeItem(key);
        } catch {
            // Ignore storage lock errors
        }
    }
}

export function findStorageKeys(predicate: (key: string, value: string | null) => boolean): string[] {
    if (typeof localStorage === 'undefined') return [];
    const matched: string[] = [];
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (key && predicate(key, localStorage.getItem(key))) {
                matched.push(key);
            }
        }
    } catch {
        // Ignore storage enumeration errors
    }
    return matched;
}
