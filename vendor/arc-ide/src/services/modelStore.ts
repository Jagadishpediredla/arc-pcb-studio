import { getCompatStorage } from '../utils/arcStorage';
/**
 * modelStore.ts — Offline-capable model registry with hash-based sync.
 *
 * Flow:
 *  1. On startup: load models from localStorage (instant, works offline)
 *  2. On connect: fetch /models/owner from cloud
 *     - Compare models_hash with stored hash
 *     - If changed (or first time): update localStorage
 *     - If same: use cached copy without re-parsing
 *  3. Exposes getModels(), getModelPricing(id), getDefaultModel()
 */

const STORAGE_KEY = 'arc-owner-models-v1';

export interface ModelPricing {
    cached_input_per_1m: number; // USD per 1M cache-hit input tokens
    input_per_1m: number;        // USD per 1M normal input tokens
    output_per_1m: number;       // USD per 1M output tokens
}

export interface OwnerModel {
    id: string;
    name: string;
    description?: string;
    is_free?: boolean;
    is_default?: boolean;
    category?: string;
    provider?: string;
    pricing?: ModelPricing;
}

interface ModelStoreData {
    models: OwnerModel[];
    default_model: string;
    models_hash: string;
    fetched_at: number;
}

// ─── In-memory state ─────────────────────────────────────────────────────────
let storeData: ModelStoreData | null = null;
const subscribers = new Set<() => void>();

function notify() {
    subscribers.forEach(fn => { try { fn(); } catch { /* ignore */ } });
}

function load(): ModelStoreData | null {
    if (storeData) return storeData;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            storeData = JSON.parse(raw) as ModelStoreData;
            return storeData;
        }
    } catch { /* ignore */ }
    return null;
}

function save(data: ModelStoreData) {
    storeData = data;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        localStorage.setItem('arc-owner-models-hash', data.models_hash || '');
    } catch { /* ignore */ }
    notify();
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Returns the stored models hash for fast comparison */
export function getStoredModelsHash(): string {
    return load()?.models_hash || localStorage.getItem('arc-owner-models-hash') || '';
}

/** Returns models from cache (works offline). Empty array if never synced. */
export function getModels(): OwnerModel[] {
    return load()?.models ?? [];
}

/** Returns the server-designated default model ID. */
export function getDefaultModel(): string {
    return load()?.default_model ?? '';
}

/** Returns pricing for a model ID from the synced Go server catalog, or null if not available. */
export function getModelPricing(modelId: string): ModelPricing | null {
    if (modelId.includes(':free')) {
        return { cached_input_per_1m: 0, input_per_1m: 0, output_per_1m: 0 };
    }
    const models = load()?.models ?? [];
    const exact = models.find(m => m.id === modelId);
    if (exact?.pricing) return exact.pricing;
    const partial = models.find(m => modelId.includes(m.id) || m.id.includes(modelId));
    if (partial?.pricing) return partial.pricing;

    return null;
}

/**
 * Calculate credits used for a single LLM turn.
 * Formula: (cached * cached_price + normal * input_price + output * output_price) / 2500
 * (2500 = per-dollar credit divisor at 1x cost, ₹100/$ rate)
 */
export function calculateCredits(
    modelId: string,
    cachedTokens: number,
    normalTokens: number,
    outputTokens: number,
): number {
    const pricing = getModelPricing(modelId);
    if (!pricing) return 0;
    const costUSD = (
        cachedTokens * pricing.cached_input_per_1m +
        normalTokens * pricing.input_per_1m +
        outputTokens * pricing.output_per_1m
    ) / 1_000_000;
    // Credits = cost in USD × 100 (INR) / credit_price_inr
    // credit_price_inr = $0.0004 per credit at 1x cost → ₹0.04/credit
    // So: credits = costUSD * 100 / 0.04 = costUSD * 2500
    return costUSD * 2500;
}

/** Subscribe to model store changes (fires when sync updates cache). */
export function subscribeToModelStore(fn: () => void): () => void {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
}

import { serverConfig } from './serverConfig';

/**
 * Resolves Cloud Run / Go server endpoint for model synchronization.
 */
function resolveTargetUrl(explicitBaseUrl?: string): string {
    if (explicitBaseUrl) return explicitBaseUrl.replace(/\/+$/, '');
    return serverConfig.getActiveBaseUrl();
}

async function fetchModelsFromEndpoint(targetUrl: string, cachedHash: string, force: boolean): Promise<{ models: OwnerModel[]; defaultModel: string; serverHash: string; unchanged: boolean } | null> {
    const isHttpsWeb = typeof window !== 'undefined' && window.location.protocol === 'https:' && !Boolean((window as any).__TAURI__ || (window as any).__TAURI_INTERNALS__);
    if (isHttpsWeb && (targetUrl.includes('127.0.0.1') || targetUrl.includes('localhost'))) {
        return null;
    }
    const queryHash = !force && cachedHash ? cachedHash : '';
    const querySuffix = force ? '?force=1' : (queryHash ? `?hash=${encodeURIComponent(queryHash)}` : '');
    let reachedServer = false;
    try {
        const syncUrl = `${targetUrl}/models/sync${querySuffix}`;
        const res = await fetch(syncUrl, {
            headers: {
                'Accept': 'application/json',
                ...(queryHash ? { 'If-None-Match': `"${queryHash}"` } : {})
            },
            signal: AbortSignal.timeout(5000),
        });
        reachedServer = true;

        if (res.status === 304 && !force) {
            return { models: [], defaultModel: '', serverHash: cachedHash, unchanged: true };
        }
        if (res.ok) {
            const data = await res.json();
            if (data.status === 'unchanged' && !force) {
                return { models: [], defaultModel: '', serverHash: cachedHash, unchanged: true };
            }
            if (Array.isArray(data.models) && data.models.length > 0) {
                return {
                    models: data.models,
                    defaultModel: data.default_model ?? '',
                    serverHash: data.models_hash || data.hash || '',
                    unchanged: false,
                };
            }
        }
    } catch {
        // Network error / server unreachable: skip second probe on same host so fallback triggers immediately
    }

    if (!reachedServer) return null;

    try {
        const res = await fetch(`${targetUrl}/models/owner`, {
            headers: {
                'Accept': 'application/json',
                ...(queryHash ? { 'If-None-Match': `"${queryHash}"` } : {})
            },
            signal: AbortSignal.timeout(5000),
        });
        if (res.status === 304 && !force) {
            return { models: [], defaultModel: '', serverHash: cachedHash, unchanged: true };
        }
        if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.models) && data.models.length > 0) {
                return {
                    models: data.models,
                    defaultModel: data.default_model ?? '',
                    serverHash: data.models_hash || data.hash || '',
                    unchanged: false,
                };
            }
        }
    } catch {}

    return null;
}

export async function syncModelsFromCloud(baseUrl?: string, force: boolean = false): Promise<boolean> {
    try {
        const primaryUrl = resolveTargetUrl(baseUrl);
        if (!primaryUrl) return false;

        const cachedHash = getStoredModelsHash();
        let result = await fetchModelsFromEndpoint(primaryUrl, cachedHash, force);

        const fallbackCloudUrl = serverConfig.getCloudUrl();
        if (!result && fallbackCloudUrl && primaryUrl !== fallbackCloudUrl) {
            result = await fetchModelsFromEndpoint(fallbackCloudUrl, cachedHash, force);
        }

        if (!result || result.unchanged || result.models.length === 0) {
            return false;
        }

        const { models, defaultModel, serverHash } = result;
        if (serverHash && serverHash === cachedHash && !force) {
            return false;
        }

        save({
            models,
            default_model: defaultModel || models.find(m => m.is_default)?.id || models[0]?.id || '',
            models_hash: serverHash,
            fetched_at: Date.now(),
        });
        console.log('[ModelStore] Models synchronized from Cloud Run SSOT (hash:', (serverHash || '').slice(0, 8), ', count:', models.length, ')');
        return true;
    } catch {
        return false;
    }
}

// Auto-pull models once when Arc IDE first starts up (one-shot, strictly no periodic polling)
if (typeof window !== 'undefined') {
    setTimeout(() => {
        syncModelsFromCloud().catch(() => {});
    }, 250);
}
