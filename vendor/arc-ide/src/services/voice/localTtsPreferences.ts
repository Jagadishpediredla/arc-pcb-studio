/**
 * localTtsPreferences.ts
 *
 * Voice options and preferences for the on-device Phonon 31M streaming TTS engine.
 */

import { arcConfigManager } from '../config/arcConfigManager';

export interface LocalTtsVoiceOption {
    id: string;
    name: string;
    style: string;
    gender: 'Male' | 'Female';
}

export const LOCAL_TTS_VOICES: LocalTtsVoiceOption[] = [
    { id: 'Easton', name: 'Easton', style: 'Conversational', gender: 'Male' },
    { id: 'Zoey', name: 'Zoey', style: 'Engaging', gender: 'Female' },
    { id: 'Harper', name: 'Harper', style: 'Confident', gender: 'Female' },
    { id: 'Preston', name: 'Preston', style: 'Resonant', gender: 'Male' },
];

export const DEFAULT_LOCAL_TTS_VOICE = 'Easton';
export const LOCAL_TTS_VOICE_STORAGE_KEY = 'arc_local_tts_voice';
export const LOCAL_TTS_SETTINGS_CHANGED_EVENT = 'arc-local-tts-settings-changed';

export function getStoredLocalTtsVoice(): string {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
        return DEFAULT_LOCAL_TTS_VOICE;
    }
    const saved = localStorage.getItem(LOCAL_TTS_VOICE_STORAGE_KEY);
    if (!saved || !saved.trim()) return DEFAULT_LOCAL_TTS_VOICE;
    const trimmed = saved.trim();
    const match = LOCAL_TTS_VOICES.find(v => v.id.toLowerCase() === trimmed.toLowerCase());
    return match ? match.id : DEFAULT_LOCAL_TTS_VOICE;
}

export function setStoredLocalTtsVoice(voice: string): string {
    const trimmed = voice && voice.trim() ? voice.trim() : DEFAULT_LOCAL_TTS_VOICE;
    const match = LOCAL_TTS_VOICES.find(v => v.id.toLowerCase() === trimmed.toLowerCase());
    const next = match ? match.id : DEFAULT_LOCAL_TTS_VOICE;
    arcConfigManager.set('voice', 'local_tts_voice', next);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(LOCAL_TTS_VOICE_STORAGE_KEY, next);
            window.dispatchEvent(new CustomEvent(LOCAL_TTS_SETTINGS_CHANGED_EVENT, { detail: { voice: next } }));
        } catch {}
    }
    return next;
}
