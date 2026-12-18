/**
 * phononService.ts
 *
 * Frontend service bridge for the pure-Rust Phonon 31M on-device streaming TTS engine.
 */

import { Channel, invoke } from '@tauri-apps/api/core';
import { getStoredLocalTtsVoice } from './localTtsPreferences';

export interface PhononStatus {
    installed: boolean;
    model_dir: string;
    voices: string[];
    sample_rate: number;
    error?: string | null;
}

class PhononService {
    private warmedVoices = new Set<string>();

    public async isReady(): Promise<PhononStatus> {
        return invoke<PhononStatus>('is_phonon_ready').catch(() => ({
            installed: false,
            model_dir: '',
            voices: [],
            sample_rate: 24000,
            error: 'Failed to query phonon status',
        }));
    }

    public async ensureInstalled(): Promise<PhononStatus> {
        return invoke<PhononStatus>('ensure_phonon_installed');
    }

    public async warmup(voice?: string): Promise<void> {
        const targetVoice = (voice && voice.trim()) || getStoredLocalTtsVoice();
        if (this.warmedVoices.has(targetVoice)) return;
        this.warmedVoices.add(targetVoice);
        await invoke('warmup_local_tts', { voice: targetVoice }).catch(err => {
            console.warn('[PhononService] Warmup warning:', err);
            this.warmedVoices.delete(targetVoice);
        });
    }

    public async cancel(utteranceId?: string): Promise<void> {
        await invoke('cancel_local_tts', { utteranceId: utteranceId || null }).catch(() => {});
    }

    public async streamSpeech(
        text: string,
        onChunk: (pcm: Float32Array) => void,
        voice?: string,
        utteranceId?: string
    ): Promise<void> {
        const cleanText = text.trim();
        if (!cleanText) return;

        const uid = utteranceId || `phonon-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const selectedVoice = voice || getStoredLocalTtsVoice();

        const channel = new Channel<number[]>();
        channel.onmessage = (chunk: number[]) => {
            if (chunk && chunk.length > 0) {
                onChunk(new Float32Array(chunk));
            }
        };

        await invoke('stream_local_tts', {
            text: cleanText,
            voice: selectedVoice,
            utteranceId: uid,
            onAudioChunk: channel,
        });
    }
}

export const phononService = new PhononService();
