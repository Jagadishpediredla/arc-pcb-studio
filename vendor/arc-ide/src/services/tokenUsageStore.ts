/**
 * Token Usage Store - UI cache for authoritative cloud usage.
 * Local recording is kept only as fallback/offline compatibility.
 */

import { calculateCredits } from './modelStore';

export interface TokenUsageEntry {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    timestamp: number;
    model: string;
    cached?: boolean;
    compressed?: boolean;
}

export interface TokenStats {
    prompt: number;
    completion: number;
    total: number;
    count: number;
}

/** 3-category token breakdown per model, accumulated across all internal turns. */
export interface ModelTokenStats {
    cachedInput: number;   // Cache hit input tokens (discounted cache pricing)
    normalInput: number;   // Cache miss input tokens (standard input pricing)
    outputTokens: number;  // Output/completion tokens
    totalTokens: number;   // Sum of all three
    turnCount: number;     // Number of LLM turns accumulated
    creditsUsed: number;   // Cumulative credits consumed by this model
    lastUpdated?: number;
}

export function calculateModelCredits(model: string, normalInput: number, cachedInput: number, outputTokens: number): number {
    return calculateCredits(model, cachedInput, normalInput, outputTokens);
}

export interface CloudTokenSummary {
    daily: TokenStats;
    session: TokenStats;
    allTime: TokenStats;
    byModel: Record<string, TokenStats>;
    quota: {
        dailyLimit: number;
        dailyUsed: number;
        dailyRemaining: number;
        isLimited: boolean;
        dailyCreditLimit?: number;
        dailyCreditsUsed?: number;
        dailyCreditsLeft?: number;
        monthlyPool?: number;
        weeklyPool?: number;
        activePool?: number;
        activeCapacity?: number;
        weeklyCapacity?: number;
        lastRefill5hr?: string;
        lastRefillWeekly?: string;
        planTier?: string;
    };
}

export interface TokenStore {
    allTime: TokenStats;
    byModel: Record<string, TokenStats>;
    /** Permanent 3-category breakdown per model, persisted across sessions. */
    byModelDetailed: Record<string, ModelTokenStats>;
    tokensSaved: {
        byCache: number;
        byCompression: number;
        byDeduplication: number;
    };
    sessionStart: number;
    session: TokenStats;
    daily: TokenStats;
    quota: CloudTokenSummary['quota'];
    history: TokenUsageEntry[];
    lastUpdated: number;
    version: number;
    source: 'cloud' | 'local';
}

const STORAGE_KEY = 'aura-token-usage-v2';
const MAX_HISTORY = 50;

function zeroStats(): TokenStats {
    return { prompt: 0, completion: 0, total: 0, count: 0 };
}

function zeroModelStats(): ModelTokenStats {
    return { cachedInput: 0, normalInput: 0, outputTokens: 0, totalTokens: 0, turnCount: 0, creditsUsed: 0 };
}

function createDefaultStore(): TokenStore {
    return {
        allTime: zeroStats(),
        byModel: {},
        byModelDetailed: {},
        tokensSaved: { byCache: 0, byCompression: 0, byDeduplication: 0 },
        sessionStart: Date.now(),
        session: zeroStats(),
        daily: zeroStats(),
        quota: { dailyLimit: 2_000_000, dailyUsed: 0, dailyRemaining: 2_000_000, isLimited: false, dailyCreditLimit: 10.0, dailyCreditsUsed: 0.0, dailyCreditsLeft: 10.0 },
        history: [],
        lastUpdated: Date.now(),
        version: 2,
        source: 'local',
    };
}

let store: TokenStore | null = null;
const listeners = new Set<() => void>();

function loadStore(): TokenStore {
    if (store) return store;
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved) as TokenStore;
            parsed.sessionStart = Date.now();
            parsed.session = parsed.session || zeroStats();
            parsed.daily = parsed.daily || zeroStats();
            parsed.quota = parsed.quota || { dailyLimit: 2_000_000, dailyUsed: 0, dailyRemaining: 2_000_000, isLimited: false };
            parsed.source = parsed.source || 'local';
            // Migrate older stores that lack byModelDetailed
            parsed.byModelDetailed = parsed.byModelDetailed || {};
            store = parsed;
            return store;
        }
    } catch (e) {
        console.warn('[TokenStore] Failed to load:', e);
    }
    store = createDefaultStore();
    return store;
}

function saveStore(): void {
    if (!store) return;
    try {
        store.lastUpdated = Date.now();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) {
        console.warn('[TokenStore] Failed to save:', e);
    }
}

function notifyListeners(): void {
    listeners.forEach((fn) => fn());
}

export function recordTokenUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number; model: string; cached?: boolean; compressed?: boolean }): void {
    const s = loadStore();

if (typeof window !== 'undefined') {
    window.addEventListener('arc-credits-updated', (e: any) => {
        const rem = e?.detail?.remaining_credits ?? e?.detail?.balance_usd ?? e?.detail?.credits;
        if (typeof rem === 'number' && Number.isFinite(rem)) {
            const s = loadStore();
            if (s.quota) {
                s.quota.dailyCreditsLeft = Math.max(0, Number(rem.toFixed(4)));
                s.quota.activePool = Math.max(0, Number(rem.toFixed(4)));
                s.quota.isLimited = rem <= 0.00001;
            }
            saveStore();
            notifyListeners();
        }
    });
}
    const entry: TokenUsageEntry = { ...usage, timestamp: Date.now() };
    s.source = 'local';
    s.allTime.prompt += usage.promptTokens;
    s.allTime.completion += usage.completionTokens;
    s.allTime.total += usage.totalTokens;
    s.allTime.count += 1;
    s.session.prompt += usage.promptTokens;
    s.session.completion += usage.completionTokens;
    s.session.total += usage.totalTokens;
    s.session.count += 1;
    s.daily.prompt += usage.promptTokens;
    s.daily.completion += usage.completionTokens;
    s.daily.total += usage.totalTokens;
    s.daily.count += 1;
    if (!s.byModel[usage.model]) s.byModel[usage.model] = zeroStats();
    s.byModel[usage.model].prompt += usage.promptTokens;
    s.byModel[usage.model].completion += usage.completionTokens;
    s.byModel[usage.model].total += usage.totalTokens;
    s.byModel[usage.model].count += 1;
    s.history.unshift(entry);
    if (s.history.length > MAX_HISTORY) s.history = s.history.slice(0, MAX_HISTORY);
    saveStore();
    notifyListeners();
}

export function setCloudUsageSummary(summary: any): void {
    const s = loadStore();
    s.source = 'cloud';
    
    if (summary.daily) {
        s.daily = {
            prompt: summary.daily.prompt ?? summary.daily.prompt_tokens ?? 0,
            completion: summary.daily.completion ?? summary.daily.completion_tokens ?? 0,
            total: summary.daily.total ?? summary.daily.total_tokens ?? 0,
            count: summary.daily.count ?? summary.daily.request_count ?? 0,
        };
    }
    if (summary.session) {
        s.session = {
            prompt: summary.session.prompt ?? summary.session.prompt_tokens ?? 0,
            completion: summary.session.completion ?? summary.session.completion_tokens ?? 0,
            total: summary.session.total ?? summary.session.total_tokens ?? 0,
            count: summary.session.count ?? summary.session.request_count ?? 0,
        };
    }
    if (summary.allTime) {
        s.allTime = {
            prompt: summary.allTime.prompt ?? summary.allTime.prompt_tokens ?? 0,
            completion: summary.allTime.completion ?? summary.allTime.completion_tokens ?? 0,
            total: summary.allTime.total ?? summary.allTime.total_tokens ?? 0,
            count: summary.allTime.count ?? summary.allTime.request_count ?? 0,
        };
    }
    if (summary.byModel) {
        s.byModel = {};
        for (const [model, stats] of Object.entries(summary.byModel)) {
            const anyStats = stats as any;
            s.byModel[model] = {
                prompt: anyStats.prompt ?? anyStats.prompt_tokens ?? 0,
                completion: anyStats.completion ?? anyStats.completion_tokens ?? 0,
                total: anyStats.total ?? anyStats.total_tokens ?? 0,
                count: anyStats.count ?? anyStats.request_count ?? 0,
            };
        }
    } else if (summary.by_model) {
        s.byModel = {};
        for (const [model, stats] of Object.entries(summary.by_model)) {
            const anyStats = stats as any;
            s.byModel[model] = {
                prompt: anyStats.prompt ?? anyStats.prompt_tokens ?? 0,
                completion: anyStats.completion ?? anyStats.completion_tokens ?? 0,
                total: anyStats.total ?? anyStats.total_tokens ?? 0,
                count: anyStats.count ?? anyStats.request_count ?? 0,
            };
        }
    }

    if (summary.quota) {
        s.quota = {
            dailyLimit: summary.quota.dailyLimit ?? summary.quota.daily_limit ?? 2000000,
            dailyUsed: summary.quota.dailyUsed ?? summary.quota.daily_used ?? 0,
            dailyRemaining: summary.quota.dailyRemaining ?? summary.quota.daily_remaining ?? 0,
            isLimited: !!(summary.quota.isLimited ?? summary.quota.is_limited),
            dailyCreditLimit: summary.quota.dailyCreditLimit ?? summary.quota.daily_credit_limit ?? 10.0,
            dailyCreditsUsed: summary.quota.dailyCreditsUsed ?? summary.quota.daily_credits_used ?? 0.0,
            dailyCreditsLeft: summary.quota.dailyCreditsLeft ?? summary.quota.daily_credits_left ?? 10.0,
            monthlyPool: summary.quota.monthlyPool ?? summary.quota.monthly_pool ?? 3750.0,
            weeklyPool: summary.quota.weeklyPool ?? summary.quota.weekly_pool ?? 720.0,
            activePool: summary.quota.activePool ?? summary.quota.active_pool ?? 200.0,
            activeCapacity: summary.quota.activeCapacity ?? summary.quota.active_capacity ?? 200.0,
            weeklyCapacity: summary.quota.weeklyCapacity ?? summary.quota.weekly_capacity ?? 1800.0,
            lastRefill5hr: summary.quota.lastRefill5hr ?? summary.quota.last_refill_5hr,
            lastRefillWeekly: summary.quota.lastRefillWeekly ?? summary.quota.last_refill_weekly,
            planTier: summary.quota.planTier ?? summary.quota.plan_tier ?? '$5 Tier',
        };
    }
    saveStore();
    notifyListeners();
}

export function recordTokensSaved(type: 'cache' | 'compression' | 'deduplication', amount: number): void {
    const s = loadStore();
    if (type === 'cache') s.tokensSaved.byCache += amount;
    if (type === 'compression') s.tokensSaved.byCompression += amount;
    if (type === 'deduplication') s.tokensSaved.byDeduplication += amount;
    saveStore();
    notifyListeners();
}

/**
 * Record a single LLM turn's token usage broken down into 3 categories.
 * Accumulates permanently per model in localStorage AND updates the high-level
 * allTime / daily / session totals so the footer and Usage tab always show live counts.
 *
 * @param model  - Model ID (e.g. "deepseek/deepseek-v4-flash")
 * @param cached - Cache hit input tokens for this turn
 * @param normal - Cache miss (normal) input tokens for this turn
 * @param output - Output/completion tokens for this turn
 */
export function recordTurnUsage(model: string, cached: number, normal: number, output: number): void {
    const s = loadStore();
    const key = model.trim() || 'unknown';

    // ── Per-model detailed breakdown ──────────────────────────────────────────
    if (!s.byModelDetailed[key]) {
        s.byModelDetailed[key] = zeroModelStats();
    }
    const entry = s.byModelDetailed[key];
    entry.cachedInput += cached;
    entry.normalInput += normal;
    entry.outputTokens += output;
    entry.totalTokens += cached + normal + output;
    entry.turnCount += 1;
    entry.creditsUsed = calculateModelCredits(key, entry.normalInput, entry.cachedInput, entry.outputTokens);
    entry.lastUpdated = Date.now();

    // ── High-level accumulators (prompt = cached + normal, completion = output) ─
    const promptTokens = cached + normal;
    const completionTokens = output;
    const totalTokens = promptTokens + completionTokens;

    s.allTime.prompt += promptTokens;
    s.allTime.completion += completionTokens;
    s.allTime.total += totalTokens;
    s.allTime.count += 1;

    s.session.prompt += promptTokens;
    s.session.completion += completionTokens;
    s.session.total += totalTokens;
    s.session.count += 1;

    s.daily.prompt += promptTokens;
    s.daily.completion += completionTokens;
    s.daily.total += totalTokens;
    s.daily.count += 1;

    // Estimate turn credits and deduct from local activePool for immediate UI responsiveness
    const turnCredits = calculateModelCredits(key, normal, cached, output);
    if (s.quota) {
        s.quota.dailyCreditsUsed = Number(((s.quota.dailyCreditsUsed || 0) + turnCredits).toFixed(4));
        if (s.quota.dailyCreditsLeft !== undefined) {
            s.quota.dailyCreditsLeft = Math.max(0, Number(((s.quota.dailyCreditsLeft || 0) - turnCredits).toFixed(4)));
        }
        if (s.quota.activePool !== undefined) {
            s.quota.activePool = Math.max(0, Number(((s.quota.activePool || 0) - turnCredits).toFixed(4)));
        }
    }

    // ── Per-model simple breakdown (for byModel fallback in footer) ───────────
    if (!s.byModel[key]) s.byModel[key] = zeroStats();
    s.byModel[key].prompt += promptTokens;
    s.byModel[key].completion += completionTokens;
    s.byModel[key].total += totalTokens;
    s.byModel[key].count += 1;

    s.source = 'local';
    saveStore();
    notifyListeners();
}

export function getModelDetailedStats(): Record<string, ModelTokenStats> {
    return loadStore().byModelDetailed;
}

export function getTokenStats(): TokenStore { return loadStore(); }
export function getTokenDisplayString(): string {
    const total = loadStore().allTime.total;
    if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`;
    if (total >= 1_000) return `${(total / 1_000).toFixed(1)}K`;
    return String(total);
}
export function getSessionTokens(): number { return loadStore().session.total; }
export function getAllTimeTokens(): number { return loadStore().allTime.total; }
export function getTotalTokensSaved(): number {
    const s = loadStore();
    return s.tokensSaved.byCache + s.tokensSaved.byCompression + s.tokensSaved.byDeduplication;
}
export function subscribeToTokenStore(callback: () => void): () => void { listeners.add(callback); return () => listeners.delete(callback); }
export function resetTokenStats(): void { store = createDefaultStore(); saveStore(); notifyListeners(); }
export function exportTokenStats(): string { return JSON.stringify(loadStore(), null, 2); }
export function estimateTokens(text: string): number {
    if (!text) return 0;
    let cjkCount = 0;
    let nonCjkCount = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) {
            cjkCount++;
        } else {
            nonCjkCount++;
        }
    }
    const baseTokens = Math.ceil(nonCjkCount / 4) + Math.ceil(cjkCount * 1.5);
    return baseTokens + (baseTokens > 0 ? 4 : 0);
}

export function getCompressionRatio(): number {
    const s = loadStore();
    const totalSaved = getTotalTokensSaved();
    const totalUsed = s.allTime.total;
    if (totalUsed === 0) return 0;
    return totalSaved / (totalUsed + totalSaved);
}

loadStore();
