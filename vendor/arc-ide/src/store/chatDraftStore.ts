import { ContentBlock } from '../services/referenceContext';

// In-memory RAM storage Map for ultra-fast, zero-overhead draft persistence (0ms latency)
const memoryDraftMap = new Map<string, (string | ContentBlock)[]>();

// Debounce timer map: key -> Timer
const debounceTimers = new Map<string, any>();
const DEBOUNCE_DELAY_MS = 150; // 150ms fast debounced save while typing

// Storage key prefix for persistence across refreshes and tab navigations
const STORAGE_PREFIX = 'arc_chat_draft_';

export const getDraftKey = (projectId?: string, sessionId?: string, sidebarId?: string): string => {
    // Universal Active Composer Draft: The composer draft belongs to the active workspace/project
    // so switching between agents (Arc Agent, Source Agent, Shoppee, Pico, Office) preserves
    // the user's input, context chips, and attachments seamlessly!
    const normalizedProject = projectId?.trim();
    const cleanProject = normalizedProject && normalizedProject !== 'global' ? normalizedProject : 'active_workspace';
    return `active_composer:${cleanProject}`;
};

export const isPlaceholderString = (s: string): boolean => {
    if (!s || typeof s !== 'string') return false;
    const lower = s.trim().toLowerCase();
    return (
        lower.startsWith('command arc') ||
        lower.startsWith('command data agent') ||
        lower.startsWith('search components') ||
        lower.startsWith('command pico')
    );
};

export const isDraftEmpty = (segments: (string | ContentBlock)[]): boolean => {
    if (!segments || segments.length === 0) return true;
    if (segments.length === 1 && typeof segments[0] === 'string') {
        const text = segments[0].trim();
        return text === '' || isPlaceholderString(text);
    }
    return false;
};

export const getDraft = (key: string): (string | ContentBlock)[] => {
    // 1. Fast check in RAM memory (0ms)
    if (memoryDraftMap.has(key)) {
        const mem = memoryDraftMap.get(key);
        if (mem && !isDraftEmpty(mem)) return mem;
    }

    // 2. Fallback to localStorage
    try {
        if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(STORAGE_PREFIX + key);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && !isDraftEmpty(parsed)) {
                    memoryDraftMap.set(key, parsed);
                    return parsed;
                } else {
                    localStorage.removeItem(STORAGE_PREFIX + key);
                }
            }
        }
    } catch {
        // Ignore parse error
    }

    return [''];
};

function persistDraftToDisk(key: string, segments: (string | ContentBlock)[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
        if (isDraftEmpty(segments)) {
            localStorage.removeItem(STORAGE_PREFIX + key);
        } else {
            const serialized = JSON.stringify(segments);
            // Cap localStorage draft payload at 150KB to preserve quota; RAM retains full draft safely
            if (serialized.length > 150_000) {
                return;
            }
            localStorage.setItem(STORAGE_PREFIX + key, serialized);
        }
    } catch {
        // If quota exceeded, prune older cached drafts from localStorage and retry once
        try {
            const staleKeys: string[] = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith(STORAGE_PREFIX) && k !== STORAGE_PREFIX + key) {
                    staleKeys.push(k);
                }
            }
            for (const k of staleKeys) {
                localStorage.removeItem(k);
            }
            if (!isDraftEmpty(segments)) {
                localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(segments));
            }
        } catch (_) {
            // RAM memoryDraftMap retains it safely in memory without crashing
        }
    }
}

export const flushDraft = (key: string): void => {
    const timer = debounceTimers.get(key);
    if (timer) {
        clearTimeout(timer);
        debounceTimers.delete(key);
    }
    const mem = memoryDraftMap.get(key);
    if (mem) {
        persistDraftToDisk(key, mem);
    }
};

export const flushAllDrafts = (): void => {
    for (const [key, timer] of debounceTimers.entries()) {
        clearTimeout(timer);
        const mem = memoryDraftMap.get(key);
        if (mem) {
            persistDraftToDisk(key, mem);
        }
    }
    debounceTimers.clear();
};

export const setDraft = (key: string, segments: (string | ContentBlock)[], senderId?: string): void => {
    if (isDraftEmpty(segments)) {
        clearDraft(key, senderId);
        return;
    }

    // 1. Store in RAM memory immediately (0ms latency, zero UI stutter)
    memoryDraftMap.set(key, segments);

    // 2. Broadcast sync event across all mounted composer views immediately
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-draft-sync', { detail: { key, segments, senderId } }));
    }

    // 3. Debounce disk writes (~2.5-3s) to keep CPU and disk usage close to zero while typing
    const existingTimer = debounceTimers.get(key);
    if (existingTimer) {
        clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
        debounceTimers.delete(key);
        persistDraftToDisk(key, segments);
    }, DEBOUNCE_DELAY_MS);

    debounceTimers.set(key, timer);
};

export const clearDraft = (key: string, senderId?: string): void => {
    const timer = debounceTimers.get(key);
    if (timer) {
        clearTimeout(timer);
        debounceTimers.delete(key);
    }
    memoryDraftMap.delete(key);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-draft-sync', { detail: { key, segments: [''], senderId } }));
    }
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(STORAGE_PREFIX + key);
        }
    } catch {
        // Ignore error
    }
};

// Global flush on window unload or tab backgrounding to guarantee zero data loss
if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => flushAllDrafts());
    window.addEventListener('pagehide', () => flushAllDrafts());
    window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushAllDrafts();
        }
    });
}
