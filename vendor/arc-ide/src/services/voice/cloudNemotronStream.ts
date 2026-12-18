/**
 * cloudNemotronStream.ts
 *
 * Ultra-low-latency, VAD-gated cloud STT streaming session backed by
 * NVIDIA Nemotron 3.5 ASR Streaming Multilingual 0.6B via Arc Cloud Engine -> OpenRouter.
 *
 * Cost & Latency Safeguards:
 * - Zero persistent idle sockets (reuses pooled HTTP/2 on-demand only while speaking)
 * - Strips leading/trailing silence before encoding WAV so silent seconds are never billed
 * - Skips redundant final call when the latest interim response already covers trailing speech
 * - Immediately aborts any in-flight request via AbortController on stop, cancel, mute, or pause
 */

import { adkClient } from '../adk/adkClient';
import type { CloudSttDetailedResult } from '../adk/client/adkServicesApi';

export const DEFAULT_CLOUD_STT_MODEL = 'nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b';
export const CLOUD_STT_STATS_EVENT = 'arc-cloud-stt-stats-updated';

export interface StreamingSttSession {
    start(): Promise<void>;
    pushPcm16(samples: Int16Array | number[], onInterim?: (text: string) => void): void;
    pushPcm16Bytes(bytes: Uint8Array, onInterim?: (text: string) => void): void;
    finish(): Promise<string>;
    cancel(): void;
}

export interface CloudSttTelemetry {
    model: string;
    provider: string;
    lastLatencyMs: number;
    lastAudioSeconds: number;
    lastCostUsd: number;
    skippedSilence: boolean;
    updatedAt: number;
}

export type CloudTranscribeFn = (
    base64Audio: string,
    options?: {
        signal?: AbortSignal;
        mode?: 'interim' | 'final';
        model?: string;
        language?: string;
    }
) => Promise<CloudSttDetailedResult>;

const SAMPLE_RATE = 16000;
const SPEECH_RMS_THRESHOLD = 0.011;
const PRE_POST_ROLL_SAMPLES = Math.round(SAMPLE_RATE * 0.16); // 160ms padding around speech
const MIN_INTERIM_NEW_SPEECH_SAMPLES = Math.round(SAMPLE_RATE * 0.64); // 640ms real speech before interim poll
const INTERIM_COOLDOWN_MS = 850;
const ALREADY_COVERED_TRAILING_SAMPLES = Math.round(SAMPLE_RATE * 0.22); // 220ms tolerance to skip duplicate final call

let lastTelemetry: CloudSttTelemetry | null = null;

export function getLastCloudSttTelemetry(): CloudSttTelemetry | null {
    return lastTelemetry;
}

function recordCloudTelemetry(res: CloudSttDetailedResult): void {
    lastTelemetry = {
        model: res.model || DEFAULT_CLOUD_STT_MODEL,
        provider: res.provider || 'openrouter',
        lastLatencyMs: res.latencyMs,
        lastAudioSeconds: res.audioSeconds,
        lastCostUsd: res.costUsd,
        skippedSilence: res.skippedSilence,
        updatedAt: Date.now(),
    };
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(CLOUD_STT_STATS_EVENT, { detail: lastTelemetry }));
    }
}

function encodeInt16ToWavBase64(samples: Int16Array, sampleRate = SAMPLE_RATE): string {
    const dataLength = samples.byteLength;
    const wavBuffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(wavBuffer);
    const writeStr = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataLength, true);

    new Uint8Array(wavBuffer, 44).set(
        new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
    );

    const bytes = new Uint8Array(wavBuffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(
            null,
            Array.from(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)))
        );
    }
    return btoa(binary);
}

export class CloudNemotronStream implements StreamingSttSession {
    private chunks: Int16Array[] = [];
    private totalSamples = 0;
    private firstSpeechSample = -1;
    private lastSpeechSample = -1;
    private lastDispatchedSpeechSample = 0;
    private lastCompletedSpeechSample = 0;
    private lastInterimAt = 0;
    private interimInFlight = false;
    private activeController: AbortController | null = null;
    private latestText = '';
    private closed = false;
    private readonly transcribeFn: CloudTranscribeFn;
    private readonly model: string;

    constructor(options?: { transcribeFn?: CloudTranscribeFn; model?: string }) {
        this.transcribeFn =
            options?.transcribeFn ||
            ((b64, opts) => adkClient.transcribeAudioCloudDetailed(b64, opts));
        this.model = options?.model || DEFAULT_CLOUD_STT_MODEL;
    }

    async start(): Promise<void> {
        this.closed = false;
    }

    pushPcm16(samples: Int16Array | number[], onInterim?: (text: string) => void): void {
        if (this.closed || samples.length === 0) return;

        const copy = samples instanceof Int16Array ? new Int16Array(samples) : Int16Array.from(samples);
        let sumSq = 0;
        for (let i = 0; i < copy.length; i++) {
            const norm = copy[i] / 32768;
            sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / copy.length);

        const chunkStart = this.totalSamples;
        this.chunks.push(copy);
        this.totalSamples += copy.length;

        if (rms >= SPEECH_RMS_THRESHOLD) {
            if (this.firstSpeechSample === -1) {
                this.firstSpeechSample = chunkStart;
            }
            this.lastSpeechSample = this.totalSamples;
        }

        if (!onInterim || this.firstSpeechSample === -1 || this.interimInFlight) {
            return;
        }

        const now = Date.now();
        const newSpeechSpan = this.lastSpeechSample - this.lastDispatchedSpeechSample;
        if (
            newSpeechSpan >= MIN_INTERIM_NEW_SPEECH_SAMPLES &&
            now - this.lastInterimAt >= INTERIM_COOLDOWN_MS
        ) {
            this.dispatchInterim(onInterim);
        }
    }

    pushPcm16Bytes(bytes: Uint8Array, onInterim?: (text: string) => void): void {
        if (this.closed || bytes.byteLength < 2) return;
        const count = Math.floor(bytes.byteLength / 2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
        const pcm = new Int16Array(count);
        for (let i = 0; i < count; i++) {
            pcm[i] = view.getInt16(i * 2, true);
        }
        this.pushPcm16(pcm, onInterim);
    }

    private extractTrimmedSpeechWav(): string | null {
        if (this.firstSpeechSample === -1 || this.lastSpeechSample <= this.firstSpeechSample) {
            return null;
        }
        const startSample = Math.max(0, this.firstSpeechSample - PRE_POST_ROLL_SAMPLES);
        const endSample = Math.min(this.totalSamples, this.lastSpeechSample + PRE_POST_ROLL_SAMPLES);
        const length = endSample - startSample;
        if (length < 1600) {
            // Ignore ultra-brief clicks (< 100ms)
            return null;
        }

        const trimmed = new Int16Array(length);
        let cursor = 0;
        let outOffset = 0;
        for (const chunk of this.chunks) {
            const chunkEnd = cursor + chunk.length;
            if (chunkEnd > startSample && cursor < endSample) {
                const sliceStart = Math.max(0, startSample - cursor);
                const sliceEnd = Math.min(chunk.length, endSample - cursor);
                trimmed.set(chunk.subarray(sliceStart, sliceEnd), outOffset);
                outOffset += sliceEnd - sliceStart;
            }
            cursor = chunkEnd;
            if (cursor >= endSample) break;
        }

        return encodeInt16ToWavBase64(trimmed, SAMPLE_RATE);
    }

    private dispatchInterim(onInterim: (text: string) => void): void {
        const wavB64 = this.extractTrimmedSpeechWav();
        if (!wavB64) return;

        const targetSpeechMark = this.lastSpeechSample;
        this.interimInFlight = true;
        this.lastInterimAt = Date.now();
        this.lastDispatchedSpeechSample = targetSpeechMark;

        const controller = new AbortController();
        this.activeController = controller;

        void this.transcribeFn(wavB64, {
            signal: controller.signal,
            mode: 'interim',
            model: this.model,
        })
            .then((res) => {
                if (this.closed || controller.signal.aborted) return;
                recordCloudTelemetry(res);
                const clean = (res.text || '').trim();
                this.lastCompletedSpeechSample = Math.max(
                    this.lastCompletedSpeechSample,
                    targetSpeechMark
                );
                if (clean) {
                    this.latestText = clean;
                    onInterim(clean);
                }
            })
            .catch(() => {
                // Swallow aborted / transient interim errors so final flush stays resilient
            })
            .finally(() => {
                if (this.activeController === controller) {
                    this.activeController = null;
                }
                this.interimInFlight = false;
            });
    }

    async finish(): Promise<string> {
        this.closed = true;
        if (this.activeController) {
            this.activeController.abort();
            this.activeController = null;
        }

        if (this.firstSpeechSample === -1) {
            this.chunks = [];
            return '';
        }

        // Fast zero-cost path: if the last completed interim already captured trailing speech,
        // skip the duplicate final network call and return instantly.
        const uncoveredTail = this.lastSpeechSample - this.lastCompletedSpeechSample;
        if (this.latestText && uncoveredTail < ALREADY_COVERED_TRAILING_SAMPLES) {
            this.chunks = [];
            return this.latestText;
        }

        const wavB64 = this.extractTrimmedSpeechWav();
        this.chunks = [];
        if (!wavB64) {
            return this.latestText;
        }

        const finalController = new AbortController();
        this.activeController = finalController;
        try {
            const res = await this.transcribeFn(wavB64, {
                signal: finalController.signal,
                mode: 'final',
                model: this.model,
            });
            recordCloudTelemetry(res);
            const clean = (res.text || '').trim();
            return clean || this.latestText;
        } finally {
            if (this.activeController === finalController) {
                this.activeController = null;
            }
        }
    }

    cancel(): void {
        this.closed = true;
        if (this.activeController) {
            this.activeController.abort();
            this.activeController = null;
        }
        this.chunks = [];
        this.totalSamples = 0;
        this.firstSpeechSample = -1;
        this.lastSpeechSample = -1;
        this.latestText = '';
        this.interimInFlight = false;
    }
}
