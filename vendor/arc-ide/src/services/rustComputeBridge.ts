import { invoke } from '@tauri-apps/api/core';
import { parseAnsi } from '../utils/ansiParser';
import { redactSecrets } from '../utils/security';

export interface RawSerialLineInput {
    port: string;
    line: string;
    timestamp: number;
}

export interface ProcessedSerialLine {
    formatted: string;
    clean_text: string;
    lower_text: string;
    color: string;
    timestamp: number;
}

export interface DetectedSerialCrash {
    crash_type: string;
    summary: string;
    timestamp: number;
}

export interface ProcessedSerialBatchResult {
    lines: ProcessedSerialLine[];
    detected_crash: DetectedSerialCrash | null;
    last_timestamp: number;
}

export interface DiffHunkInput {
    oldText: string | null;
    newText: string;
}

export interface StructuredDiffRow {
    kind: 'add' | 'del' | 'hdr' | 'ctx';
    text: string;
}

export interface StructuredDiffResult {
    rows: StructuredDiffRow[];
    added: number;
    removed: number;
}

export interface FuzzyFileCandidate {
    id: string;
    name: string;
    path: string;
    isRecent?: boolean;
}

const isTauriRuntime = (): boolean =>
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

// ── Fast LRU Cache for Parsed ANSI Serial Lines ─────────────────────────────
const MAX_SERIAL_LINE_CACHE = 1200;
const parsedLineCache = new Map<string, { clean_text: string; text: string; lower_text: string; color: string }>();

export function getCachedParsedSerialLine(formattedLine: string): {
    clean_text: string;
    text: string;
    lower_text: string;
    color: string;
} {
    const cached = parsedLineCache.get(formattedLine);
    if (cached) return cached;

    const { text, color } = parseAnsi(formattedLine);
    const entry = {
        clean_text: text,
        text,
        lower_text: text.toLowerCase(),
        color,
    };
    if (parsedLineCache.size >= MAX_SERIAL_LINE_CACHE) {
        const oldestKey = parsedLineCache.keys().next().value;
        if (oldestKey !== undefined) parsedLineCache.delete(oldestKey);
    }
    parsedLineCache.set(formattedLine, entry);
    return entry;
}

export function formatSerialTimestampFast(
    timestamp: number,
    prevTimestamp: number,
    mode: 'time' | 'delta' | 'iso' | 'none'
): string {
    if (mode === 'none') return '';
    if (mode === 'delta') {
        const delta = prevTimestamp > 0 ? Math.max(0, timestamp - prevTimestamp) : 0;
        return `[+${delta}ms] `;
    }
    // Fast integer math timestamp formatting (avoids Date.toLocaleTimeString() per-line allocation)
    const d = new Date(timestamp);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    if (mode === 'iso') {
        const ms = String(d.getMilliseconds()).padStart(3, '0');
        return `[${hh}:${mm}:${ss}.${ms}] `;
    }
    return `[${hh}:${mm}:${ss}] `;
}

export function processSerialBatchSyncFallback(
    lines: RawSerialLineInput[],
    connectedPort: string | null,
    timestampMode: 'time' | 'delta' | 'iso' | 'none',
    lastTimestamp: number
): ProcessedSerialBatchResult {
    let prevTs = lastTimestamp;
    let detectedCrash: DetectedSerialCrash | null = null;
    const processed: ProcessedSerialLine[] = [];

    for (let i = 0; i < lines.length; i++) {
        const item = lines[i];
        if (connectedPort && item.port !== connectedPort) continue;

        const prefix = formatSerialTimestampFast(item.timestamp, prevTs, timestampMode);
        prevTs = item.timestamp;
        const formatted = `${prefix}${item.line}`;
        const parsed = getCachedParsedSerialLine(formatted);
        const lower = parsed.lower_text;

        if (
            lower.includes('guru meditation error') ||
            lower.includes('loadprohibited') ||
            lower.includes('storeprohibited') ||
            lower.includes('corrupt heap') ||
            lower.includes('hardfault') ||
            lower.includes('stack overflow') ||
            lower.includes('watchdog reset') ||
            lower.includes('rst:0x10') ||
            lower.includes('panic')
        ) {
            detectedCrash = {
                crash_type: lower.includes('guru')
                    ? 'ESP32 Guru Meditation'
                    : lower.includes('hardfault')
                    ? 'ARM Cortex-M HardFault'
                    : lower.includes('heap')
                    ? 'Heap Memory Corruption'
                    : 'MCU Hardware Panic',
                summary: redactSecrets(item.line),
                timestamp: item.timestamp,
            };
        }

        processed.push({
            formatted,
            clean_text: parsed.clean_text,
            lower_text: parsed.lower_text,
            color: parsed.color,
            timestamp: item.timestamp,
        });
    }

    return {
        lines: processed,
        detected_crash: detectedCrash,
        last_timestamp: prevTs,
    };
}

/**
 * Offloads large serial telemetry batches (>= 25 lines) to Rust single-pass byte scanner,
 * while handling small bursts synchronously with O(1) LRU-cached ANSI parsing & integer timestamp math.
 */
export async function processSerialBatchHybrid(
    lines: RawSerialLineInput[],
    connectedPort: string | null,
    timestampMode: 'time' | 'delta' | 'iso' | 'none',
    lastTimestamp: number
): Promise<ProcessedSerialBatchResult> {
    if (isTauriRuntime() && lines.length >= 25) {
        try {
            const res = await invoke<ProcessedSerialBatchResult>('rust_process_serial_batch', {
                lines,
                connectedPort: connectedPort || null,
                timestampMode,
                lastTimestamp,
            });
            for (const l of res.lines) {
                if (parsedLineCache.size < MAX_SERIAL_LINE_CACHE) {
                    parsedLineCache.set(l.formatted, {
                        clean_text: l.clean_text,
                        text: l.clean_text,
                        lower_text: l.lower_text,
                        color: l.color,
                    });
                }
            }
            return res;
        } catch {
            // Fall through to fast sync path
        }
    }
    return processSerialBatchSyncFallback(lines, connectedPort, timestampMode, lastTimestamp);
}

// ── Structured Diff Computation (Rust Myers Diff + LRU Cache) ───────────────
const MAX_DIFF_CACHE = 120;
const structuredDiffCache = new Map<string, StructuredDiffResult>();

function computeDiffCacheKey(rawDiff?: string, hunks?: DiffHunkInput[]): string {
    const rawStr = rawDiff || JSON.stringify(hunks || []);
    let hash = 5381;
    for (let i = 0; i < rawStr.length; i++) {
        hash = ((hash << 5) + hash) ^ rawStr.charCodeAt(i);
    }
    return `diff:${rawStr.length}:${hash >>> 0}`;
}

export function computeStructuredDiffSyncFallback(
    rawDiff?: string,
    hunks?: DiffHunkInput[]
): StructuredDiffResult {
    const key = computeDiffCacheKey(rawDiff, hunks);
    const cached = structuredDiffCache.get(key);
    if (cached) return cached;

    const rows: StructuredDiffRow[] = [];
    let added = 0;
    let removed = 0;

    if (rawDiff && rawDiff.trim()) {
        const lines = rawDiff.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (
                line.startsWith('+++') ||
                line.startsWith('---') ||
                line.startsWith('diff ') ||
                line.startsWith('index ') ||
                line.startsWith('@@')
            ) {
                rows.push({ kind: 'hdr', text: line });
            } else if (line.startsWith('+')) {
                added++;
                rows.push({ kind: 'add', text: line });
            } else if (line.startsWith('-')) {
                removed++;
                rows.push({ kind: 'del', text: line });
            } else {
                rows.push({ kind: 'ctx', text: line });
            }
        }
    } else if (hunks && hunks.length > 0) {
        for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
            const hunk = hunks[hIdx];
            if (hIdx > 0) rows.push({ kind: 'hdr', text: '⋯' });
            if (hunk.oldText !== null && hunk.oldText !== undefined) {
                const oldLines = hunk.oldText ? hunk.oldText.split(/\r?\n/) : [];
                for (let i = 0; i < oldLines.length; i++) {
                    removed++;
                    rows.push({ kind: 'del', text: `- ${oldLines[i]}` });
                }
            }
            if (hunk.newText) {
                const newLines = hunk.newText.split(/\r?\n/);
                for (let i = 0; i < newLines.length; i++) {
                    added++;
                    rows.push({ kind: 'add', text: `+ ${newLines[i]}` });
                }
            }
        }
    }

    const result = { rows, added, removed };
    if (structuredDiffCache.size >= MAX_DIFF_CACHE) {
        const firstKey = structuredDiffCache.keys().next().value;
        if (firstKey !== undefined) structuredDiffCache.delete(firstKey);
    }
    structuredDiffCache.set(key, result);
    return result;
}

export async function computeStructuredDiffHybrid(
    rawDiff?: string,
    hunks?: DiffHunkInput[]
): Promise<StructuredDiffResult> {
    const key = computeDiffCacheKey(rawDiff, hunks);
    const cached = structuredDiffCache.get(key);
    if (cached) return cached;

    if (isTauriRuntime()) {
        try {
            const res = await invoke<StructuredDiffResult>('rust_compute_structured_diff', {
                rawDiff: rawDiff || null,
                hunks: hunks || null,
            });
            if (structuredDiffCache.size >= MAX_DIFF_CACHE) {
                const firstKey = structuredDiffCache.keys().next().value;
                if (firstKey !== undefined) structuredDiffCache.delete(firstKey);
            }
            structuredDiffCache.set(key, res);
            return res;
        } catch {
            // Fall through to sync fallback
        }
    }

    return computeStructuredDiffSyncFallback(rawDiff, hunks);
}

// ── Workspace File Fuzzy Scoring (Rust Subsequence + Recency Engine) ────────
export async function fuzzyScoreWorkspaceFilesHybrid(
    candidates: FuzzyFileCandidate[],
    query: string,
    limit: number = 40
): Promise<FuzzyFileCandidate[] | null> {
    if (!isTauriRuntime() || candidates.length < 80) {
        return null; // Let fast in-memory memo handle small (<80 file) lists synchronously
    }
    try {
        return await invoke<FuzzyFileCandidate[]>('rust_fuzzy_score_files', {
            candidates: candidates.map(c => ({
                id: c.id,
                name: c.name,
                path: c.path,
                isRecent: Boolean(c.isRecent),
            })),
            query,
            limit,
        });
    } catch {
        return null;
    }
}

export interface TokenBatchEstimateResult {
    total_tokens: number;
    per_item_tokens: number[];
    total_bytes: number;
}

export function estimateTokensSyncFast(text: string): number {
    if (!text) return 0;
    return Math.max(1, Math.ceil(text.length / 4));
}

export async function estimateTokensBatchHybrid(texts: string[]): Promise<TokenBatchEstimateResult> {
    if (isTauriRuntime() && texts.length >= 20) {
        try {
            return await invoke<TokenBatchEstimateResult>('rust_estimate_tokens_batch', { texts });
        } catch {
            // Fall through to sync
        }
    }
    let total_tokens = 0;
    let total_bytes = 0;
    const per_item_tokens = new Array<number>(texts.length);
    for (let i = 0; i < texts.length; i++) {
        const t = texts[i] || '';
        total_bytes += t.length;
        const tok = estimateTokensSyncFast(t);
        total_tokens += tok;
        per_item_tokens[i] = tok;
    }
    return { total_tokens, per_item_tokens, total_bytes };
}

