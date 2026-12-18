import { getCompatStorage, setCompatStorage } from './arcStorage';

export const CREDITS_PER_USD = 1_000;
const WINDOW_5H_STORAGE_KEY = 'arc_user_window_5h';

export interface FiveHourWindowSnapshot {
    enabled: boolean;
    limit_usd: number;
    used_usd: number;
    remaining_usd: number;
    limit_credits: number;
    used_credits: number;
    remaining_credits: number;
    remaining_percent: number;
    used_percent: number;
    is_limited: boolean;
    started_at?: string;
    resets_at?: string;
    reset_in_seconds?: number;
}

export interface UpgradePlanOption {
    id: string;
    label: string;
    priceLabel: string;
    creditsLabel: string;
    isRenewal?: boolean;
}

/**
 * Converts a cloud USD credit balance into user-facing integer credits (1 USD = 1,000 Credits).
 * Cloud storage and token-cost deductions always remain in exact USD; only local display converts.
 */
export function usdToCredits(usd: number | null | undefined): number {
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0.00001) {
        return 0;
    }
    return Math.max(1, Math.round(usd * CREDITS_PER_USD));
}

export function formatCredits(usd: number | null | undefined): string {
    return usdToCredits(usd).toLocaleString('en-US');
}

export function loadCachedFiveHourWindow(): FiveHourWindowSnapshot | null {
    try {
        const raw = getCompatStorage(WINDOW_5H_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || typeof parsed.enabled !== 'boolean') {
            return null;
        }
        return parsed as FiveHourWindowSnapshot;
    } catch {
        return null;
    }
}

export function saveCachedFiveHourWindow(win: FiveHourWindowSnapshot | null | undefined): void {
    if (!win || typeof win !== 'object' || typeof win.enabled !== 'boolean') return;
    try {
        setCompatStorage(WINDOW_5H_STORAGE_KEY, JSON.stringify(win));
    } catch {
        // Ignore storage write errors
    }
}

/**
 * Evaluates a server-authoritative 5-hour window snapshot against the current clock.
 * When resets_at has elapsed, automatically reflects 100% remaining until the next server sync.
 */
export function resolveLiveFiveHourWindow(
    win: FiveHourWindowSnapshot | null | undefined,
    nowMs: number = Date.now()
): FiveHourWindowSnapshot | null {
    if (!win || !win.enabled) return null;
    if (win.resets_at) {
        const resetMs = Date.parse(win.resets_at);
        if (Number.isFinite(resetMs) && nowMs >= resetMs) {
            return {
                ...win,
                used_usd: 0,
                remaining_usd: win.limit_usd,
                used_credits: 0,
                remaining_credits: win.limit_credits,
                remaining_percent: 100,
                used_percent: 0,
                is_limited: false,
                started_at: '',
                resets_at: '',
                reset_in_seconds: 0,
            };
        }
        if (Number.isFinite(resetMs)) {
            const resetInSeconds = Math.max(0, Math.ceil((resetMs - nowMs) / 1000));
            return {
                ...win,
                reset_in_seconds: resetInSeconds,
            };
        }
    }
    return win;
}

export function formatResetCountdown(resetsAt?: string, nowMs: number = Date.now()): string | null {
    if (!resetsAt) return null;
    const resetMs = Date.parse(resetsAt);
    if (!Number.isFinite(resetMs)) return null;
    const diffSec = Math.ceil((resetMs - nowMs) / 1000);
    if (diffSec <= 0) return null;
    const hours = Math.floor(diffSec / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    if (hours > 0) {
        return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    }
    if (mins > 0) return `${mins}m`;
    return '<1m';
}

export function getNextUpgradePlan(currentPlanId: string): UpgradePlanOption {
    const id = (currentPlanId || 'free').toLowerCase().trim();
    if (id === 'arc_starter_2' || id.includes('starter')) {
        return { id: 'arc_builder_5', label: 'Arc Builder', priceLabel: '$5/mo', creditsLabel: '5,000 Credits' };
    }
    if (id === 'arc_builder_5' || id.includes('builder')) {
        return { id: 'arc_pro_10', label: 'Arc Studio Pro', priceLabel: '$10/mo', creditsLabel: '10,000 Credits' };
    }
    if (id === 'arc_pro_10' || id.includes('pro')) {
        return { id: 'arc_pro_10', label: 'Arc Studio Pro', priceLabel: '$10/mo', creditsLabel: '10,000 Credits', isRenewal: true };
    }
    return { id: 'arc_starter_2', label: 'Arc Starter', priceLabel: '$2/mo', creditsLabel: '2,000 Credits' };
}

export function getNextMonthlyRenewalDate(now: Date = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
}

export function openSettingsCreditsTab(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('app-open-settings', { detail: { category: 'usage' } }));
}
