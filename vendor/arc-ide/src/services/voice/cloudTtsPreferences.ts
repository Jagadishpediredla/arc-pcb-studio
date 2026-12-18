import { arcConfigManager } from '../config/arcConfigManager';

export type GoogleTtsVoiceId =
    | 'Puck'
    | 'Charon'
    | 'Kore'
    | 'Fenrir'
    | 'Aoede'
    | 'Zephyr'
    | 'Leda'
    | 'Orus'
    | 'Sulafat'
    | 'Vindemiatrix'
    | 'Achernar'
    | 'Achird'
    | 'Algenib'
    | 'Algieba'
    | 'Alnilam'
    | 'Autonoe'
    | 'Callirrhoe'
    | 'Despina'
    | 'Enceladus'
    | 'Erinome'
    | 'Gacrux'
    | 'Iapetus'
    | 'Laomedeia'
    | 'Pulcherrima'
    | 'Rasalgethi'
    | 'Sadachbia'
    | 'Sadaltager'
    | 'Schedar'
    | 'Umbriel'
    | 'Zubenelgenubi';

export interface GoogleTtsVoiceOption {
    id: GoogleTtsVoiceId;
    name: string;
    style: string;
}

export const DEFAULT_GOOGLE_TTS_VOICE: GoogleTtsVoiceId = 'Puck';
export const DEFAULT_GOOGLE_TTS_SPEED = 1.0;
export const GOOGLE_TTS_MIN_SPEED = 0.7;
export const GOOGLE_TTS_MAX_SPEED = 1.5;

export const GOOGLE_TTS_VOICE_STORAGE_KEY = 'arc_google_tts_voice';
export const GOOGLE_TTS_SPEED_STORAGE_KEY = 'arc_google_tts_speed';
export const GOOGLE_TTS_SETTINGS_CHANGED_EVENT = 'arc-google-tts-settings-changed';

/**
 * Official prebuilt Gemini / Vertex AI Text-to-Speech voice catalog.
 */
export const GOOGLE_TTS_VOICES: GoogleTtsVoiceOption[] = [
    { id: 'Puck', name: 'Puck', style: 'Upbeat' },
    { id: 'Kore', name: 'Kore', style: 'Firm' },
    { id: 'Charon', name: 'Charon', style: 'Informative' },
    { id: 'Zephyr', name: 'Zephyr', style: 'Bright' },
    { id: 'Fenrir', name: 'Fenrir', style: 'Excitable' },
    { id: 'Aoede', name: 'Aoede', style: 'Breezy' },
    { id: 'Leda', name: 'Leda', style: 'Youthful' },
    { id: 'Orus', name: 'Orus', style: 'Steady' },
    { id: 'Sulafat', name: 'Sulafat', style: 'Warm' },
    { id: 'Vindemiatrix', name: 'Vindemiatrix', style: 'Gentle' },
    { id: 'Achernar', name: 'Achernar', style: 'Soft' },
    { id: 'Achird', name: 'Achird', style: 'Friendly' },
    { id: 'Algenib', name: 'Algenib', style: 'Gravelly' },
    { id: 'Algieba', name: 'Algieba', style: 'Smooth' },
    { id: 'Alnilam', name: 'Alnilam', style: 'Confident' },
    { id: 'Autonoe', name: 'Autonoe', style: 'Clear' },
    { id: 'Callirrhoe', name: 'Callirrhoe', style: 'Easygoing' },
    { id: 'Despina', name: 'Despina', style: 'Balanced' },
    { id: 'Enceladus', name: 'Enceladus', style: 'Breathy' },
    { id: 'Erinome', name: 'Erinome', style: 'Crisp' },
    { id: 'Gacrux', name: 'Gacrux', style: 'Mature' },
    { id: 'Iapetus', name: 'Iapetus', style: 'Articulate' },
    { id: 'Laomedeia', name: 'Laomedeia', style: 'Lively' },
    { id: 'Pulcherrima', name: 'Pulcherrima', style: 'Forward' },
    { id: 'Rasalgethi', name: 'Rasalgethi', style: 'Composed' },
    { id: 'Sadachbia', name: 'Sadachbia', style: 'Energetic' },
    { id: 'Sadaltager', name: 'Sadaltager', style: 'Analytical' },
    { id: 'Schedar', name: 'Schedar', style: 'Even' },
    { id: 'Umbriel', name: 'Umbriel', style: 'Calm' },
    { id: 'Zubenelgenubi', name: 'Zubenelgenubi', style: 'Casual' },
];

const VOICE_MAP = new Map<string, GoogleTtsVoiceId>(
    GOOGLE_TTS_VOICES.map((v) => [v.id.toLowerCase(), v.id])
);

export function normalizeGoogleTtsVoice(raw?: string | null): GoogleTtsVoiceId {
    if (!raw) return DEFAULT_GOOGLE_TTS_VOICE;
    const matched = VOICE_MAP.get(raw.trim().toLowerCase());
    return matched || DEFAULT_GOOGLE_TTS_VOICE;
}

export function normalizeGoogleTtsSpeed(raw?: number | null): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
        return DEFAULT_GOOGLE_TTS_SPEED;
    }
    const clamped = Math.min(GOOGLE_TTS_MAX_SPEED, Math.max(GOOGLE_TTS_MIN_SPEED, raw));
    return Math.round(clamped * 100) / 100;
}

export function getStoredGoogleTtsVoice(): GoogleTtsVoiceId {
    try {
        if (typeof localStorage === 'undefined') return DEFAULT_GOOGLE_TTS_VOICE;
        return normalizeGoogleTtsVoice(localStorage.getItem(GOOGLE_TTS_VOICE_STORAGE_KEY));
    } catch {
        return DEFAULT_GOOGLE_TTS_VOICE;
    }
}

export function setStoredGoogleTtsVoice(voice: string): GoogleTtsVoiceId {
    const normalized = normalizeGoogleTtsVoice(voice);
    arcConfigManager.set('voice', 'google_tts_voice', normalized);
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(GOOGLE_TTS_VOICE_STORAGE_KEY, normalized);
        }
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(GOOGLE_TTS_SETTINGS_CHANGED_EVENT, {
                detail: { voice: normalized, speed: getStoredGoogleTtsSpeed() },
            }));
        }
    } catch {}
    return normalized;
}

export function getStoredGoogleTtsSpeed(): number {
    try {
        if (typeof localStorage === 'undefined') return DEFAULT_GOOGLE_TTS_SPEED;
        const raw = localStorage.getItem(GOOGLE_TTS_SPEED_STORAGE_KEY);
        if (!raw) return DEFAULT_GOOGLE_TTS_SPEED;
        return normalizeGoogleTtsSpeed(parseFloat(raw));
    } catch {
        return DEFAULT_GOOGLE_TTS_SPEED;
    }
}

export function setStoredGoogleTtsSpeed(speed: number): number {
    const normalized = normalizeGoogleTtsSpeed(speed);
    arcConfigManager.set('voice', 'google_tts_speed', normalized, { debounceMs: 120 });
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(GOOGLE_TTS_SPEED_STORAGE_KEY, normalized.toFixed(2));
        }
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(GOOGLE_TTS_SETTINGS_CHANGED_EVENT, {
                detail: { voice: getStoredGoogleTtsVoice(), speed: normalized },
            }));
        }
    } catch {}
    return normalized;
}
