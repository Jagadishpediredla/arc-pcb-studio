/**
 * Unified Path Normalization for Arc IDE.
 * 
 * Rules:
 * 1. Always use forward slashes (/) internally for state and keys.
 * 2. Always lowercase for case-insensitive comparison (especially on Windows).
 * 3. Remove trailing slashes.
 */
export const normalizePath = (path: string): string => {
    if (!path) return '';
    return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
};

/**
 * Returns the parent directory using forward slashes.
 */
export const getParentPath = (path: string): string => {
    const normalized = normalizePath(path);
    const parts = normalized.split('/');
    if (parts.length <= 1) return normalized;
    return parts.slice(0, -1).join('/');
};

/**
 * Checks if two paths are identical after normalization.
 */
export const isSamePath = (a: string, b: string): boolean => {
    return normalizePath(a) === normalizePath(b);
};

/**
 * Joins path segments using forward slashes and normalizes the result.
 */
export const joinPath = (...parts: string[]): string => {
    return normalizePath(parts.filter(Boolean).join('/'));
};
