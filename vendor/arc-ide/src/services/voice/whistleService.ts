/**
 * Standalone ONNX Moonshine v2 English Streaming STT Service
 * - Zero cloud calls when local engine is selected
 * - Real incremental chunked streaming + speculative prefix decode
 * - Full lookahead flush on stop so mid-sentence clicks never drop trailing words
 */

import { invoke } from '@tauri-apps/api/core';
import { permissionManager } from '../permissions/permissionManager';
import {
    getStoredSttEngine,
    getWhistlePreferences,
    type MoonshineVariant,
} from './moonshineEcosystem';

import { CloudNemotronStream, type StreamingSttSession } from './cloudNemotronStream';
export * from './moonshineEcosystem';
export * from './cloudNemotronStream';

export interface WhistleCallbacks {
    onInterim?: (text: string) => void;
    onFinal?: (text: string) => void;
    onError?: (err: Error) => void;
    onStatusChange?: (status: 'idle' | 'recording' | 'transcribing') => void;
    onVolume?: (volume: number) => void;
}

export interface WhistleStatus {
    installed: boolean;
    engine_path: string;
    model_path: string;
    model_size_bytes: number;
    variant?: string;
    installed_variants?: string[];
}

export interface WhistleResult {
    success: boolean;
    text: string;
    language: string;
    ttft_ms: number;
    total_ms?: number;
    decode_tps: number;
    audio_ms?: number;
    rtf?: number;
    error?: string;
}

const STREAM_PUSH_SAMPLES = 1280; // 80ms @ 16kHz
const INTERIM_DECODE_MS = 280;

/**
 * Reusable incremental ONNX stream helper for both chat dictation and Echo voice capture.
 */
export class LocalMoonshineStream implements StreamingSttSession {
    private sessionId: string | null = null;
    private startPromise: Promise<string> | null = null;
    private pushQueue: Promise<void> = Promise.resolve();
    private pendingSamples: number[] = [];
    private lastInterimAt = 0;
    private latestText = '';
    private closed = false;

    async start(): Promise<void> {
        if (this.closed) return;
        const prefs = getWhistlePreferences();
        await invoke('set_moonshine_keep_warm_ttl', { ttlSecs: prefs.keepWarmTtlSecs }).catch(() => null);
        if (this.closed) return;
        this.startPromise = invoke<string>('moonshine_stream_start', {
            modelVariant: prefs.modelVariant,
            numThreads: prefs.numThreads,
            normalizeTerms: prefs.normalizeTerms,
        });
        const sid = await this.startPromise;
        if (this.closed) {
            if (sid) {
                void invoke('moonshine_stream_cancel', { sessionId: sid }).catch(() => null);
            }
            return;
        }
        this.sessionId = sid;
    }

    pushPcm16(samples: Int16Array | number[], onInterim?: (text: string) => void): void {
        if (this.closed || samples.length === 0) return;
        for (let i = 0; i < samples.length; i++) {
            this.pendingSamples.push(samples[i]);
        }
        const now = Date.now();
        const shouldDecode = now - this.lastInterimAt >= INTERIM_DECODE_MS;
        if (this.pendingSamples.length < STREAM_PUSH_SAMPLES && !shouldDecode) {
            return;
        }
        const batch = this.pendingSamples.splice(0, this.pendingSamples.length);
        if (shouldDecode) {
            this.lastInterimAt = now;
        }
        this.enqueuePush(batch, shouldDecode, onInterim);
    }

    pushPcm16Bytes(bytes: Uint8Array, onInterim?: (text: string) => void): void {
        if (this.closed || bytes.byteLength < 2) return;
        const count = Math.floor(bytes.byteLength / 2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
        const out = new Array<number>(count);
        for (let i = 0; i < count; i++) {
            out[i] = view.getInt16(i * 2, true);
        }
        this.pushPcm16(out, onInterim);
    }

    private enqueuePush(batch: number[], decodeInterim: boolean, onInterim?: (text: string) => void): void {
        this.pushQueue = this.pushQueue.then(async () => {
            if (this.closed) return;
            const sid = this.sessionId || (this.startPromise ? await this.startPromise.catch(() => null) : null);
            if (!sid || this.closed) return;
            try {
                const text = await invoke<string>('moonshine_stream_push', {
                    sessionId: sid,
                    pcm16: batch,
                    decodeInterim,
                });
                if (!this.closed && decodeInterim && text && text.trim()) {
                    this.latestText = text.trim();
                    onInterim?.(this.latestText);
                }
            } catch {
                // Keep pipeline resilient on transient frame push errors
            }
        });
    }

    async finish(): Promise<string> {
        this.closed = true;
        const tail = this.pendingSamples.splice(0, this.pendingSamples.length);
        try {
            await this.pushQueue;
        } catch {}
        const sid = this.sessionId || (this.startPromise ? await this.startPromise.catch(() => null) : null);
        if (!sid) {
            return this.latestText;
        }
        const res = await invoke<WhistleResult>('moonshine_stream_finish', {
            sessionId: sid,
            tailPcm16: tail,
        });
        if (!res.success) {
            throw new Error(res.error || 'Local Moonshine final flush failed.');
        }
        const finalText = (res.text || '').trim();
        return finalText || this.latestText;
    }

    cancel(): void {
        this.closed = true;
        this.pendingSamples = [];
        const sid = this.sessionId;
        if (sid) {
            void invoke('moonshine_stream_cancel', { sessionId: sid }).catch(() => null);
        } else if (this.startPromise) {
            void this.startPromise
                .then((resolved) => invoke('moonshine_stream_cancel', { sessionId: resolved }))
                .catch(() => null);
        }
    }

    getLatestText(): string {
        return this.latestText;
    }
}

class WhistleService {
    private audioContext: AudioContext | null = null;
    private mediaStream: MediaStream | null = null;
    private processor: ScriptProcessorNode | null = null;
    private activeStream: StreamingSttSession | null = null;
    private isRecording = false;
    private recordingEpoch = 0;
    private currentVolume = 0;

    async isReady(modelVariant?: MoonshineVariant): Promise<boolean> {
        try {
            const variant = modelVariant ?? getWhistlePreferences().modelVariant;
            const status = await invoke<WhistleStatus>('is_whistle_ready', { modelVariant: variant });
            return status.installed;
        } catch {
            return false;
        }
    }

    async ensureReady(modelVariant?: MoonshineVariant): Promise<WhistleStatus> {
        const variant = modelVariant ?? getWhistlePreferences().modelVariant;
        return await invoke<WhistleStatus>('ensure_whistle_installed', { modelVariant: variant });
    }

    async startRecording(callbacks: WhistleCallbacks): Promise<void> {
        if (this.isRecording) {
            this.cancelRecording();
        }

        const currentEpoch = ++this.recordingEpoch;
        this.activeStream = null;
        this.isRecording = true;
        callbacks.onStatusChange?.('recording');

        const sttMode = getStoredSttEngine();
        const streamHandle: StreamingSttSession =
            sttMode === 'local' ? new LocalMoonshineStream() : new CloudNemotronStream();
        this.activeStream = streamHandle;
        void streamHandle.start().catch((err) => {
            if (this.isRecording && currentEpoch === this.recordingEpoch) {
                callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
            }
        });

        try {
            const allowed = await permissionManager.requestPermission('microphone');
            if (!allowed || !this.isRecording || currentEpoch !== this.recordingEpoch) {
                this.activeStream?.cancel();
                this.activeStream = null;
                this.isRecording = false;
                callbacks.onStatusChange?.('idle');
                return;
            }

            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    channelCount: 1,
                    sampleRate: 16000,
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                },
            });

            if (!this.isRecording || currentEpoch !== this.recordingEpoch) {
                stream.getTracks().forEach((t) => t.stop());
                this.activeStream?.cancel();
                this.activeStream = null;
                callbacks.onStatusChange?.('idle');
                return;
            }

            this.mediaStream = stream;
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({
                sampleRate: 16000,
            });
            this.audioContext = ctx;

            const source = ctx.createMediaStreamSource(stream);
            // 1024 samples @ 16kHz = 64ms low-latency streaming frames
            const processor = ctx.createScriptProcessor(1024, 1, 1);
            this.processor = processor;

            processor.onaudioprocess = (e) => {
                if (!this.isRecording || currentEpoch !== this.recordingEpoch) return;
                const channelData = e.inputBuffer.getChannelData(0);
                const pcm16 = new Int16Array(channelData.length);
                let sumSquares = 0;
                for (let i = 0; i < channelData.length; i++) {
                    const s = Math.max(-1, Math.min(1, channelData[i]));
                    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                    sumSquares += s * s;
                }

                if (this.activeStream) {
                    this.activeStream.pushPcm16(pcm16, (interim) => {
                        if (this.isRecording && currentEpoch === this.recordingEpoch) {
                            callbacks.onInterim?.(interim);
                        }
                    });
                }

                const rms = Math.sqrt(sumSquares / channelData.length);
                const vol = Math.min(1, Math.max(0, rms * 8));
                this.currentVolume = vol;
                callbacks.onVolume?.(vol);
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('arc-voice-intensity', { detail: { volume: vol } }));
                }
            };

            source.connect(processor);
            processor.connect(ctx.destination);
        } catch (err: any) {
            this.activeStream?.cancel();
            this.activeStream = null;
            this.cleanup();
            this.isRecording = false;
            callbacks.onStatusChange?.('idle');
            callbacks.onError?.(err);
            throw err;
        }
    }

    cancelRecording(): void {
        this.recordingEpoch++;
        this.isRecording = false;
        this.currentVolume = 0;
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-voice-intensity', { detail: { volume: 0 } }));
        }
        this.activeStream?.cancel();
        this.activeStream = null;
        this.cleanup();
    }

    async stopRecording(): Promise<string> {
        if (!this.isRecording) return '';

        const stopEpoch = ++this.recordingEpoch;
        this.isRecording = false;
        this.currentVolume = 0;
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-voice-intensity', { detail: { volume: 0 } }));
        }

        const streamHandle = this.activeStream;
        this.activeStream = null;
        this.cleanup();

        if (!streamHandle) return '';
        const finalText = await streamHandle.finish();
        if (stopEpoch !== this.recordingEpoch) return '';
        return finalText.trim();
    }

    async transcribeAudio(wavBase64: string): Promise<string> {
        const mode = getStoredSttEngine();
        const prefs = getWhistlePreferences();

        if (mode === 'cloud') {
            const { adkClient } = await import('../adk/adkClient');
            return await adkClient.transcribeAudioCloud(wavBase64);
        }

        const isLocalReady = await this.isReady(prefs.modelVariant);
        if (!isLocalReady) {
            throw new Error(
                'STT_MODEL_NOT_INSTALLED: Local Moonshine v2 STT model is not downloaded. Open Settings -> Voice to install it.'
            );
        }

        await invoke('set_moonshine_keep_warm_ttl', { ttlSecs: prefs.keepWarmTtlSecs }).catch(() => null);
        const res = await invoke<WhistleResult>('transcribe_with_whistle', {
            audioBase64: wavBase64,
            modelVariant: prefs.modelVariant,
            numThreads: prefs.numThreads,
            normalizeTerms: prefs.normalizeTerms,
        });
        if (!res.success) {
            throw new Error(res.error || 'Local Moonshine v2 transcription failed.');
        }
        return (res.text || '').trim();
    }

    public getIsRecording(): boolean {
        return this.isRecording;
    }

    public getVolume(): number {
        return this.isRecording ? this.currentVolume : 0;
    }


    private cleanup(): void {
        if (this.processor) {
            try { this.processor.onaudioprocess = null; } catch {}
            try { this.processor.disconnect(); } catch {}
            this.processor = null;
        }
        if (this.audioContext) {
            try { this.audioContext.close(); } catch {}
            this.audioContext = null;
        }
        if (this.mediaStream) {
            this.mediaStream.getTracks().forEach((t) => t.stop());
            this.mediaStream = null;
        }
    }
}

export const whistleService = new WhistleService();

export function encodePcm16ToWavBase64(pcmBytes: Uint8Array, sampleRate = 16000): string {
    const numChannels = 1;
    const bitsPerSample = 16;
    const dataLength = pcmBytes.byteLength;
    const wavBuffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(wavBuffer);

    const writeString = (v: DataView, offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) {
            v.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, (sampleRate * numChannels * bitsPerSample) / 8, true);
    view.setUint16(32, (numChannels * bitsPerSample) / 8, true);
    view.setUint16(34, bitsPerSample, true);
    writeString(view, 36, 'data');
    view.setUint32(40, dataLength, true);

    new Uint8Array(wavBuffer, 44).set(pcmBytes);

    const bytes = new Uint8Array(wavBuffer);
    let binary = '';
    const len = bytes.byteLength;
    for (let i = 0; i < len; i += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 0x8000, len)) as any);
    }
    return btoa(binary);
}

