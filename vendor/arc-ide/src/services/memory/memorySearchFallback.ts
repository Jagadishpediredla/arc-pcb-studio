/**
 * Fallback Memory Storage & Multi-Query Line-Window Search Engine
 *
 * Used automatically when running outside Tauri (web preview / Vitest).
 * Mirrors the exact matching semantics of `src-tauri/src/project_memory/search.rs`.
 */

import type {
    ListMemoriesResponse,
    MemoryEntry,
    MemorySearchMatch,
    ReadMemoryResponse,
    SearchMatchMode,
    SearchMemoriesResponse,
} from './projectMemoryStore';

const FALLBACK_STORAGE_PREFIX = 'arc_proj_mem_v1:';
const memoryFallbackStore = new Map<string, Map<string, { content: string; modifiedMs: number }>>();

export function normalizeProjectKey(projectRoot: string): string {
    return (projectRoot || 'default').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

export function normalizeRelPath(rel: string): string {
    const clean = (rel || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (clean.split('/').some(seg => seg === '..' || seg.startsWith('.'))) {
        throw new Error(`Invalid relative memory path: ${rel}`);
    }
    return clean;
}

export function getFallbackBucket(projectRoot: string): Map<string, { content: string; modifiedMs: number }> {
    const key = normalizeProjectKey(projectRoot);
    let bucket = memoryFallbackStore.get(key);
    if (!bucket) {
        bucket = new Map();
        if (typeof localStorage !== 'undefined') {
            try {
                const raw = localStorage.getItem(`${FALLBACK_STORAGE_PREFIX}${key}`);
                if (raw) {
                    const parsed = JSON.parse(raw) as Record<string, { content: string; modifiedMs: number }>;
                    for (const [k, v] of Object.entries(parsed)) {
                        bucket.set(k, v);
                    }
                }
            } catch {
                // Ignore corrupt local fallback entries
            }
        }
        memoryFallbackStore.set(key, bucket);
    }
    return bucket;
}

export function persistFallbackBucket(
    projectRoot: string,
    bucket: Map<string, { content: string; modifiedMs: number }>
): void {
    if (typeof localStorage === 'undefined') return;
    try {
        const key = normalizeProjectKey(projectRoot);
        const obj: Record<string, { content: string; modifiedMs: number }> = {};
        for (const [k, v] of bucket.entries()) obj[k] = v;
        localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${key}`, JSON.stringify(obj));
    } catch {
        // Ignore storage quota issues in web fallback
    }
}

export function clearFallbackMemoryBucket(projectRoot: string): void {
    const key = normalizeProjectKey(projectRoot);
    memoryFallbackStore.delete(key);
    if (typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(`${FALLBACK_STORAGE_PREFIX}${key}`); } catch { /* ignore */ }
    }
}

function prepareSearchText(val: string, caseSensitive: boolean, normalized: boolean): string {
    let out = caseSensitive ? val : val.toLowerCase();
    if (normalized) out = out.replace(/[^a-z0-9]/gi, '');
    return out;
}

export function searchTextLines(
    relPath: string,
    content: string,
    queries: string[],
    mode: SearchMatchMode,
    contextLines: number,
    caseSensitive: boolean,
    normalized: boolean
): MemorySearchMatch[] {
    const preparedQueries = queries.map(q => prepareSearchText(q, caseSensitive, normalized)).filter(Boolean);
    if (preparedQueries.length === 0) return [];

    const lines = content.split(/\r?\n/);
    const flags = lines.map(line => {
        const pLine = prepareSearchText(line, caseSensitive, normalized);
        return preparedQueries.map(q => pLine.includes(q));
    });

    const matches: MemorySearchMatch[] = [];
    const pushMatch = (startIdx: number, endIdx: number, matchedFlags: boolean[]) => {
        const cStart = Math.max(0, startIdx - contextLines);
        const cEnd = Math.min(lines.length, endIdx + contextLines + 1);
        matches.push({
            path: relPath,
            match_line_number: startIdx + 1,
            content_start_line_number: cStart + 1,
            content: lines.slice(cStart, cEnd).join('\n'),
            matched_queries: queries.filter((_, i) => matchedFlags[i]),
        });
    };

    if (mode.type === 'any') {
        flags.forEach((f, idx) => { if (f.some(Boolean)) pushMatch(idx, idx, f); });
    } else if (mode.type === 'all_on_same_line') {
        flags.forEach((f, idx) => { if (f.every(Boolean)) pushMatch(idx, idx, f); });
    } else {
        const winSize = Math.max(1, mode.line_count);
        const windows: Array<{ start: number; end: number; agg: boolean[] }> = [];
        for (let s = 0; s < lines.length; s++) {
            if (!flags[s].some(Boolean)) continue;
            const last = Math.min(lines.length - 1, s + winSize - 1);
            const agg = new Array<boolean>(preparedQueries.length).fill(false);
            for (let e = s; e <= last; e++) {
                for (let i = 0; i < agg.length; i++) agg[i] = agg[i] || flags[e][i];
                if (agg.every(Boolean)) {
                    windows.push({ start: s, end: e, agg });
                    break;
                }
            }
        }
        windows.forEach((w, idx) => {
            const containsInner = windows.some((o, oi) =>
                oi !== idx && w.start <= o.start && w.end >= o.end && (w.start !== o.start || w.end !== o.end)
            );
            if (!containsInner) pushMatch(w.start, w.end, w.agg);
        });
    }
    return matches;
}

export function fallbackList(
    projectRoot: string,
    options?: { path?: string; cursor?: string; maxResults?: number }
): ListMemoriesResponse {
    const prefix = options?.path ? normalizeRelPath(options.path) : '';
    const bucket = getFallbackBucket(projectRoot);
    const seenDirs = new Set<string>();
    const entries: MemoryEntry[] = [];

    for (const [p, file] of bucket.entries()) {
        if (prefix) {
            if (p === prefix) {
                entries.push({ path: p, entry_type: 'file', size_bytes: file.content.length, modified_ms: file.modifiedMs });
                continue;
            }
            if (!p.startsWith(`${prefix}/`)) continue;
            const rest = p.slice(prefix.length + 1);
            const slash = rest.indexOf('/');
            if (slash === -1) {
                entries.push({ path: p, entry_type: 'file', size_bytes: file.content.length, modified_ms: file.modifiedMs });
            } else {
                const dirPath = `${prefix}/${rest.slice(0, slash)}`;
                if (!seenDirs.has(dirPath)) {
                    seenDirs.add(dirPath);
                    entries.push({ path: dirPath, entry_type: 'directory', size_bytes: 0, modified_ms: file.modifiedMs });
                }
            }
        } else {
            const slash = p.indexOf('/');
            if (slash === -1) {
                entries.push({ path: p, entry_type: 'file', size_bytes: file.content.length, modified_ms: file.modifiedMs });
            } else {
                const dirPath = p.slice(0, slash);
                if (!seenDirs.has(dirPath)) {
                    seenDirs.add(dirPath);
                    entries.push({ path: dirPath, entry_type: 'directory', size_bytes: 0, modified_ms: file.modifiedMs });
                }
            }
        }
    }

    entries.sort((a, b) => a.path.localeCompare(b.path));
    const start = options?.cursor ? Math.max(0, parseInt(options.cursor, 10) || 0) : 0;
    const limit = Math.min(200, Math.max(1, options?.maxResults ?? 50));
    const slice = entries.slice(start, start + limit);
    const nextCursor = start + limit < entries.length ? String(start + limit) : null;
    return { path: options?.path ?? null, entries: slice, next_cursor: nextCursor, truncated: Boolean(nextCursor) };
}

export function fallbackRead(
    projectRoot: string,
    path: string,
    options?: { lineOffset?: number; maxLines?: number; maxChars?: number }
): ReadMemoryResponse | null {
    const rel = normalizeRelPath(path);
    const item = getFallbackBucket(projectRoot).get(rel);
    if (!item) return null;

    const lines = item.content.split(/\r?\n/);
    const offset = Math.max(1, options?.lineOffset ?? 1);
    if (offset > lines.length && lines.length > 0) return null;
    const startIdx = offset - 1;
    const endIdx = options?.maxLines ? Math.min(lines.length, startIdx + options.maxLines) : lines.length;
    const cap = options?.maxChars ?? 32_000;
    const rawSlice = lines.slice(startIdx, endIdx).join('\n');
    const truncatedByChars = rawSlice.length > cap;
    return {
        path: rel,
        start_line_number: offset,
        total_lines: lines.length,
        content: truncatedByChars ? rawSlice.slice(0, cap) : rawSlice,
        truncated: endIdx < lines.length || truncatedByChars,
    };
}

export function fallbackSearch(
    projectRoot: string,
    options: {
        queries: string[];
        matchMode?: SearchMatchMode;
        path?: string;
        cursor?: string;
        contextLines?: number;
        caseSensitive?: boolean;
        normalized?: boolean;
        maxResults?: number;
    }
): SearchMemoriesResponse {
    const mode: SearchMatchMode = options.matchMode || { type: 'any' };
    const bucket = getFallbackBucket(projectRoot);
    const prefix = options.path ? normalizeRelPath(options.path) : '';
    const ctxLines = Math.min(10, Math.max(0, options.contextLines ?? 2));
    const allMatches: MemorySearchMatch[] = [];

    for (const p of Array.from(bucket.keys()).sort((a, b) => a.localeCompare(b))) {
        if (!prefix && p === 'state.json') continue;
        if (prefix && p !== prefix && !p.startsWith(`${prefix}/`)) continue;
        const file = bucket.get(p)!;
        allMatches.push(
            ...searchTextLines(p, file.content, options.queries, mode, ctxLines, options.caseSensitive ?? false, options.normalized ?? false)
        );
    }

    const start = options.cursor ? Math.max(0, parseInt(options.cursor, 10) || 0) : 0;
    const limit = Math.min(100, Math.max(1, options.maxResults ?? 25));
    const slice = allMatches.slice(start, start + limit);
    const nextCursor = start + limit < allMatches.length ? String(start + limit) : null;
    return {
        queries: options.queries,
        match_mode: mode,
        path: options.path ?? null,
        matches: slice,
        next_cursor: nextCursor,
        truncated: Boolean(nextCursor),
    };
}
