import { invoke } from '@tauri-apps/api/core';
import { arcConfigManager } from '../config/arcConfigManager';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type VoiceEngineMode = 'local' | 'cloud';
export type MoonshineVariant = 'tiny' | 'small' | 'medium';

export interface MoonshineModelInfo {
    variant: MoonshineVariant;
    hf_id: string;
    label: string;
    params: string;
    wer: string;
    approx_size_mb: number;
    installed: boolean;
    size_bytes: number;
    model_dir: string;
}

export interface MoonshineRuntimeInfo {
    installed: boolean;
    dll_path: string;
    version_label: string;
    size_bytes: number;
}

export interface MoonshineEngineStats {
    is_warm: boolean;
    active_variant: string | null;
    threads: number;
    warmup_time_ms: number;
    last_ttft_ms: number;
    last_total_ms: number;
    last_decode_tps: number;
    last_audio_ms: number;
    last_rtf: number;
    sessions_count: number;
    keep_warm_ttl_secs: number;
    warmed_at_ms: number;
    last_used_ms: number;
}

export interface MoonshineEcosystemStatus {
    runtime: MoonshineRuntimeInfo;
    models: MoonshineModelInfo[];
    stats: MoonshineEngineStats;
    active_variant: MoonshineVariant;
    active_installed: boolean;
}

export interface MoonshineDownloadProgress {
    target: string;
    stage: string;
    file: string;
    percent: number;
    downloaded_bytes: number;
    total_bytes: number;
}

export interface WhistleSttPreferences {
    modelVariant: MoonshineVariant;
    numThreads: number;
    normalizeTerms: boolean;
    keepWarmTtlSecs: number;
}

export function normalizeMoonshineVariant(raw?: string | null): MoonshineVariant {
    const val = (raw || '').trim().toLowerCase();
    if (val === 'tiny' || val === 'moonshine-tiny' || val === 'moonshine-v2-tiny') return 'tiny';
    if (val === 'medium' || val === 'moonshine-medium' || val === 'moonshine-v2-medium') return 'medium';
    return 'small';
}

let memoryWhistlePrefs: WhistleSttPreferences = {
    modelVariant: 'small',
    numThreads: 4,
    normalizeTerms: true,
    keepWarmTtlSecs: 0,
};

export function getWhistlePreferences(): WhistleSttPreferences {
    if (typeof localStorage === 'undefined') {
        return { ...memoryWhistlePrefs };
    }
    const rawVar = localStorage.getItem('arc_stt_model_variant');
    const modelVariant = normalizeMoonshineVariant(rawVar);
    const rawThreads = Number(localStorage.getItem('arc_stt_threads'));
    const numThreads = Number.isInteger(rawThreads) && rawThreads >= 1 && rawThreads <= 16 ? rawThreads : 4;
    const normalizeTerms = localStorage.getItem('arc_stt_normalize_terms') !== 'false';
    const rawTtl = localStorage.getItem('arc_stt_keep_warm_ttl_secs');
    const parsedTtl = rawTtl === null ? 0 : Number(rawTtl);
    const keepWarmTtlSecs = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? Math.round(parsedTtl) : 0;
    return { modelVariant, numThreads, normalizeTerms, keepWarmTtlSecs };
}

export function setWhistlePreferences(patch: Partial<WhistleSttPreferences>): WhistleSttPreferences {
    const next = { ...getWhistlePreferences(), ...patch };
    next.modelVariant = normalizeMoonshineVariant(next.modelVariant);
    memoryWhistlePrefs = { ...next };
    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem('arc_stt_model_variant', next.modelVariant);
            localStorage.setItem('arc_stt_threads', String(next.numThreads));
            localStorage.setItem('arc_stt_normalize_terms', String(next.normalizeTerms));
            localStorage.setItem('arc_stt_keep_warm_ttl_secs', String(next.keepWarmTtlSecs));
        } catch {}
    }
    arcConfigManager.update({
        voice: {
            ...arcConfigManager.getSection('voice'),
            stt_variant: next.modelVariant,
            stt_threads: next.numThreads,
            stt_normalize_terms: next.normalizeTerms,
            stt_keep_warm_ttl_secs: next.keepWarmTtlSecs,
        },
    });
    if (typeof window !== 'undefined') {
        try {
            window.dispatchEvent(new CustomEvent('arc-whistle-settings-changed', { detail: next }));
        } catch {}
    }
    return next;
}

export const STT_ENGINE_KEY = 'arc_stt_engine';
export const TTS_ENGINE_KEY = 'arc_tts_engine';
export const VOICE_ENGINE_KEY = 'arc_voice_engine';

export function getStoredSttEngine(): VoiceEngineMode {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 'local';
    const saved = localStorage.getItem(STT_ENGINE_KEY);
    if (saved === 'local' || saved === 'cloud') return saved;
    const legacy = localStorage.getItem(VOICE_ENGINE_KEY);
    if (legacy === 'local' || legacy === 'cloud') return legacy;
    return 'local';
}

export function setStoredSttEngine(mode: VoiceEngineMode): void {
    arcConfigManager.set('voice', 'stt_engine', mode);
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    localStorage.setItem(STT_ENGINE_KEY, mode);
    window.dispatchEvent(new CustomEvent('arc-stt-engine-changed', { detail: { mode } }));
    window.dispatchEvent(new CustomEvent('arc-voice-engine-changed', { detail: { mode } }));
}

export function getStoredTtsEngine(): VoiceEngineMode {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 'local';
    const saved = localStorage.getItem(TTS_ENGINE_KEY);
    if (saved === 'local' || saved === 'cloud') return saved;
    const legacy = localStorage.getItem(VOICE_ENGINE_KEY);
    if (legacy === 'local' || legacy === 'cloud') return legacy;
    return 'local';
}

export function setStoredTtsEngine(mode: VoiceEngineMode): void {
    arcConfigManager.set('voice', 'tts_engine', mode);
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    localStorage.setItem(TTS_ENGINE_KEY, mode);
    window.dispatchEvent(new CustomEvent('arc-tts-engine-changed', { detail: { mode } }));
}

export function getStoredVoiceEngine(): VoiceEngineMode {
    return getStoredSttEngine();
}

export function setStoredVoiceEngine(mode: VoiceEngineMode): void {
    arcConfigManager.set('voice', 'engine_mode', mode);
    setStoredSttEngine(mode);
    setStoredTtsEngine(mode);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
        localStorage.setItem(VOICE_ENGINE_KEY, mode);
        window.dispatchEvent(new CustomEvent('arc-voice-engine-changed', { detail: { mode } }));
    }
}

export async function getMoonshineEcosystemStatus(
    variant?: MoonshineVariant
): Promise<MoonshineEcosystemStatus> {
    const modelVariant = variant ?? getWhistlePreferences().modelVariant;
    return await invoke<MoonshineEcosystemStatus>('get_moonshine_ecosystem_status', {
        modelVariant,
    });
}

export async function installMoonshineRuntime(): Promise<MoonshineRuntimeInfo> {
    return await invoke<MoonshineRuntimeInfo>('install_moonshine_runtime');
}

export async function installMoonshineModel(variant: MoonshineVariant): Promise<MoonshineEcosystemStatus> {
    return await invoke<MoonshineEcosystemStatus>('install_moonshine_model', {
        modelVariant: variant,
    });
}

export async function deleteMoonshineModel(variant: MoonshineVariant): Promise<MoonshineEcosystemStatus> {
    return await invoke<MoonshineEcosystemStatus>('delete_moonshine_model', {
        modelVariant: variant,
    });
}

export async function warmupMoonshineEngine(
    variant?: MoonshineVariant,
    includeTts = false
): Promise<MoonshineEngineStats> {
    const prefs = getWhistlePreferences();
    const modelVariant = variant ?? prefs.modelVariant;
    await invoke('set_moonshine_keep_warm_ttl', { ttlSecs: prefs.keepWarmTtlSecs }).catch(() => null);
    return await invoke<MoonshineEngineStats>('warmup_voice_engines', {
        modelVariant,
        threads: prefs.numThreads,
        includeTts,
    });
}

export async function unloadMoonshineEngine(): Promise<MoonshineEngineStats> {
    return await invoke<MoonshineEngineStats>('unload_moonshine_engine');
}

export async function setMoonshineKeepWarmTtl(ttlSecs: number): Promise<MoonshineEngineStats> {
    setWhistlePreferences({ keepWarmTtlSecs: ttlSecs });
    return await invoke<MoonshineEngineStats>('set_moonshine_keep_warm_ttl', { ttlSecs });
}

export async function getMoonshineStats(): Promise<MoonshineEngineStats> {
    return await invoke<MoonshineEngineStats>('get_moonshine_stats');
}

export async function listenMoonshineDownloadProgress(
    cb: (progress: MoonshineDownloadProgress) => void
): Promise<UnlistenFn> {
    return await listen<MoonshineDownloadProgress>('moonshine-download-progress', (ev) => {
        if (ev.payload) cb(ev.payload);
    });
}

export async function listenMoonshineStatsUpdated(
    cb: (stats: MoonshineEngineStats) => void
): Promise<UnlistenFn> {
    return await listen<MoonshineEngineStats>('moonshine-stats-updated', (ev) => {
        if (ev.payload) cb(ev.payload);
    });
}
