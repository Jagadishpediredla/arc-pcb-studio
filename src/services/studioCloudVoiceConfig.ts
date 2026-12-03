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
  warmupOnStart: boolean;
}

export const STT_ENGINE_KEY = 'arc_stt_engine';
export const TTS_ENGINE_KEY = 'arc_tts_engine';
export const VOICE_ENGINE_KEY = 'arc_voice_engine';

const DEFAULT_STATS: MoonshineEngineStats = {
  is_warm: false,
  active_variant: null,
  threads: 0,
  warmup_time_ms: 0,
  last_ttft_ms: 0,
  last_total_ms: 0,
  last_decode_tps: 0,
  last_audio_ms: 0,
  last_rtf: 0,
  sessions_count: 0,
  keep_warm_ttl_secs: 0,
  warmed_at_ms: 0,
  last_used_ms: 0,
};

const DEFAULT_RUNTIME: MoonshineRuntimeInfo = {
  installed: false,
  dll_path: '',
  version_label: 'cloud-only',
  size_bytes: 0,
};

export function normalizeMoonshineVariant(raw?: string | null): MoonshineVariant {
  if (raw === 'small' || raw === 'medium') return raw;
  return 'tiny';
}

export function getWhistlePreferences(): WhistleSttPreferences {
  return {
    modelVariant: 'tiny',
    numThreads: 2,
    normalizeTerms: true,
    keepWarmTtlSecs: 0,
    warmupOnStart: false,
  };
}

export function setWhistlePreferences(patch: Partial<WhistleSttPreferences>): WhistleSttPreferences {
  return { ...getWhistlePreferences(), ...patch };
}

/** ARC Circuit always uses direct Cloud STT — no local/cloud voice settings required. */
export function getStoredSttEngine(): VoiceEngineMode {
  return 'cloud';
}

export function setStoredSttEngine(_mode: VoiceEngineMode): void {
  try {
    localStorage.setItem(STT_ENGINE_KEY, 'cloud');
  } catch {
    // Ignore storage issues
  }
}

/** ARC Circuit always uses direct Cloud TTS — no local/cloud voice settings required. */
export function getStoredTtsEngine(): VoiceEngineMode {
  return 'cloud';
}

export function setStoredTtsEngine(_mode: VoiceEngineMode): void {
  try {
    localStorage.setItem(TTS_ENGINE_KEY, 'cloud');
  } catch {
    // Ignore storage issues
  }
}

export function getStoredVoiceEngine(): VoiceEngineMode {
  return 'cloud';
}

export function setStoredVoiceEngine(_mode: VoiceEngineMode): void {
  try {
    localStorage.setItem(VOICE_ENGINE_KEY, 'cloud');
  } catch {
    // Ignore storage issues
  }
}

export async function getMoonshineEcosystemStatus(): Promise<MoonshineEcosystemStatus> {
  return {
    runtime: DEFAULT_RUNTIME,
    models: [],
    stats: DEFAULT_STATS,
    active_variant: 'tiny',
    active_installed: false,
  };
}

export async function installMoonshineRuntime(): Promise<MoonshineRuntimeInfo> {
  return DEFAULT_RUNTIME;
}

export async function installMoonshineModel(_variant: MoonshineVariant): Promise<MoonshineEcosystemStatus> {
  return getMoonshineEcosystemStatus();
}

export async function deleteMoonshineModel(_variant: MoonshineVariant): Promise<MoonshineEcosystemStatus> {
  return getMoonshineEcosystemStatus();
}

export async function warmupMoonshineEngine(): Promise<MoonshineEngineStats> {
  return DEFAULT_STATS;
}

export async function unloadMoonshineEngine(): Promise<MoonshineEngineStats> {
  return DEFAULT_STATS;
}

export async function setMoonshineKeepWarmTtl(_ttlSecs: number): Promise<MoonshineEngineStats> {
  return DEFAULT_STATS;
}

export async function getMoonshineStats(): Promise<MoonshineEngineStats> {
  return DEFAULT_STATS;
}

export async function listenMoonshineDownloadProgress(
  _cb: (progress: MoonshineDownloadProgress) => void
): Promise<() => void> {
  return () => {};
}

export async function listenMoonshineStatsUpdated(
  _cb: (stats: MoonshineEngineStats) => void
): Promise<() => void> {
  return () => {};
}
