import { getStoredGoogleTtsSpeed, getStoredGoogleTtsVoice } from './cloudTtsPreferences';
import { PcmStreamPlayer, type PcmStreamMode } from './pcmStreamPlayer';

export interface CloudSpeechOptions {
    sessionId?: string;
    voice?: string;
    speed?: number;
    utteranceId?: string;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (err: Error) => void;
}

class CloudAudioPlayer {
    private activeUtteranceId: string | null = null;
    private utteranceSources = new Map<string, PcmStreamMode>();
    private canceledUtteranceIds = new Set<string>();
    private endedUtterances = new Set<string>();
    private currentSessionId: string | null = null;
    private speechEpoch = 0;
    private queueChain: Promise<void> = Promise.resolve();
    private activeAbortController: AbortController | null = null;
    private activeStreamCount = 0;
    private pendingQueueCount = 0;
    private isMuted = false;

    private readonly streamPlayer = new PcmStreamPlayer({
        onAudioStart: (source, utteranceId) => {
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-voice-agent-audio-start', {
                    detail: { source, utteranceId },
                }));
            }
        },
        onAudioEnd: (source, utteranceId) => {
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-voice-agent-audio-end', {
                    detail: { source, utteranceId },
                }));
            }
        },
    });

    public setMuted(muted: boolean): void {
        this.isMuted = muted;
        if (muted) {
            this.stopAndCancelCloud();
        }
    }

    public getIsMuted(): boolean {
        return this.isMuted;
    }

    public unlock(): void {
        if (this.isMuted) return;
        this.streamPlayer.unlock(24000);
    }

    public setActiveSession(sessionId?: string | null): void {
        if (sessionId && sessionId.trim()) {
            this.currentSessionId = sessionId.trim();
        }
    }

    public enqueuePcm16Base64(
        utteranceId: string,
        _seq: number,
        audioB64: string,
        sampleRate = 24000,
        sessionId?: string
    ): void {
        if (!audioB64 || this.isMuted) return;
        if (utteranceId && this.canceledUtteranceIds.has(utteranceId)) {
            return;
        }
        if (sessionId) {
            this.currentSessionId = sessionId;
        }

        const raw = atob(audioB64);
        const byteLen = raw.length;
        if (byteLen < 2) return;
        const sampleCount = Math.floor(byteLen / 2);
        const pcmBytes = new Uint8Array(byteLen);
        for (let i = 0; i < byteLen; i++) {
            pcmBytes[i] = raw.charCodeAt(i);
        }

        const pcmView = new Int16Array(pcmBytes.buffer, 0, sampleCount);
        const floatBuf = new Float32Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            floatBuf[i] = pcmView[i] / 32768.0;
        }

        this.activeUtteranceId = utteranceId;
        if (!this.utteranceSources.has(utteranceId)) {
            this.utteranceSources.set(utteranceId, 'cloud');
        }
        this.streamPlayer.enqueueFloat32(utteranceId, floatBuf, 'cloud', sampleRate || 24000);
    }

    public enqueueFloat32Chunk(
        utteranceId: string,
        samples: Float32Array | number[],
        sampleRate = 24000,
        sessionId?: string
    ): void {
        if (!samples || samples.length === 0 || this.isMuted) return;
        if (utteranceId && this.canceledUtteranceIds.has(utteranceId)) return;
        if (sessionId) this.currentSessionId = sessionId;

        const floatBuf = samples instanceof Float32Array ? samples : new Float32Array(samples);
        this.activeUtteranceId = utteranceId;
        if (!this.utteranceSources.has(utteranceId)) {
            this.utteranceSources.set(utteranceId, 'local');
        }
        this.streamPlayer.enqueueFloat32(utteranceId, floatBuf, 'local', sampleRate || 24000);
    }

    public finishUtterance(utteranceId: string): void {
        if (!utteranceId) return;
        this.endedUtterances.add(utteranceId);
        this.streamPlayer.finishUtterance(utteranceId);
    }

    public isPlaying(): boolean {
        return this.streamPlayer.isActive() || this.activeStreamCount > 0 || this.pendingQueueCount > 0;
    }

    /**
     * Queues a Vertex AI Gemini TTS SSE stream on the sequential cloud playback queue.
     * Chunks stream through PcmStreamPlayer with continuous AudioWorklet buffering.
     */
    public enqueueCloudSpeech(text: string, options: CloudSpeechOptions = {}): Promise<void> {
        const cleanText = (text || '').trim();
        if (!cleanText || this.isMuted) {
            options.onEnd?.();
            return Promise.resolve();
        }
        if (options.sessionId) {
            this.setActiveSession(options.sessionId);
        }
        const epoch = this.speechEpoch;
        this.pendingQueueCount++;
        const job = this.queueChain.then(async () => {
            try {
                await this.runCloudSpeechForEpoch(cleanText, epoch, options);
            } finally {
                this.pendingQueueCount = Math.max(0, this.pendingQueueCount - 1);
            }
        });
        this.queueChain = job.catch(() => {});
        return job;
    }

    private async runCloudSpeechForEpoch(
        cleanText: string,
        epoch: number,
        options: CloudSpeechOptions
    ): Promise<void> {
        if (epoch !== this.speechEpoch || this.isMuted) {
            options.onEnd?.();
            return;
        }

        const sessionId = (options.sessionId && options.sessionId.trim()) || this.currentSessionId || '';
        const utteranceId =
            (options.utteranceId && options.utteranceId.trim()) ||
            `cloud_utt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const controller = new AbortController();
        this.activeAbortController = controller;
        this.activeStreamCount++;
        this.utteranceSources.set(utteranceId, 'cloud');
        this.streamPlayer.beginUtterance(utteranceId, 'cloud', 24000);

        let started = false;
        let endedCalled = false;

        const notifyEndOnce = () => {
            if (endedCalled) return;
            endedCalled = true;
            options.onEnd?.();
        };

        try {
            const { adkClient } = await import('../adk/adkClient');
            await adkClient.streamVertexTTS(
                cleanText,
                options.voice || getStoredGoogleTtsVoice(),
                sessionId,
                utteranceId,
                {
                    onChunk: (payload) => {
                        if (epoch !== this.speechEpoch) return;
                        if (!started) {
                            started = true;
                            options.onStart?.();
                        }
                        this.enqueuePcm16Base64(
                            payload.utterance_id || utteranceId,
                            Number(payload.seq || 0),
                            payload.audio_b64,
                            Number(payload.sample_rate || 24000),
                            payload.session_id || sessionId || undefined
                        );
                    },
                    onEnd: (payload) => {
                        if (epoch !== this.speechEpoch) return;
                        const uid = payload?.utterance_id || utteranceId;
                        this.finishUtterance(uid);
                    },
                    onCanceled: (payload) => {
                        this.stopLocal(payload?.utterance_id || utteranceId);
                    },
                },
                controller.signal,
                options.speed ?? getStoredGoogleTtsSpeed()
            );
            if (!started && epoch === this.speechEpoch && !controller.signal.aborted) {
                throw new Error('Vertex Cloud TTS stream completed with zero audio chunks.');
            }
            this.finishUtterance(utteranceId);
            await this.streamPlayer.waitForDrain(
                utteranceId,
                Math.max(1500, this.streamPlayer.getEstimatedRemainingMs() + 1000)
            );
            notifyEndOnce();
        } catch (err: any) {
            if (controller.signal.aborted || epoch !== this.speechEpoch || err?.name === 'AbortError') {
                notifyEndOnce();
                return;
            }
            const errObj = err instanceof Error ? err : new Error(String(err));
            console.error('[CloudAudioPlayer] Vertex Cloud TTS stream error:', errObj);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-voice-tts-error', {
                    detail: { message: errObj.message, utteranceId, sessionId },
                }));
                window.dispatchEvent(new CustomEvent('arc-voice-agent-audio-end', {
                    detail: { source: 'cloud', utteranceId, error: errObj.message },
                }));
            }
            options.onError?.(errObj);
            notifyEndOnce();
            throw errObj;
        } finally {
            this.activeStreamCount = Math.max(0, this.activeStreamCount - 1);
            if (this.activeAbortController === controller) {
                this.activeAbortController = null;
            }
        }
    }

    /**
     * Queues an on-device streaming TTS pass (Phonon 31M) via Tauri IPC Channel.
     * Adaptive pre-roll buffering & continuous AudioWorklet playback prevent mid-sentence breaks and clicks.
     */
    public enqueueLocalSpeech(text: string, options: CloudSpeechOptions = {}): Promise<void> {
        const cleanText = (text || '').trim();
        if (!cleanText || this.isMuted) {
            options.onEnd?.();
            return Promise.resolve();
        }
        if (options.sessionId) {
            this.setActiveSession(options.sessionId);
        }
        const epoch = this.speechEpoch;
        this.pendingQueueCount++;
        const job = this.queueChain.then(async () => {
            try {
                await this.runLocalSpeechForEpoch(cleanText, epoch, options);
            } finally {
                this.pendingQueueCount = Math.max(0, this.pendingQueueCount - 1);
            }
        });
        this.queueChain = job.catch(() => {});
        return job;
    }

    private async runLocalSpeechForEpoch(
        cleanText: string,
        epoch: number,
        options: CloudSpeechOptions
    ): Promise<void> {
        if (epoch !== this.speechEpoch || this.isMuted) {
            options.onEnd?.();
            return;
        }

        const utteranceId =
            (options.utteranceId && options.utteranceId.trim()) ||
            `local_utt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        this.activeStreamCount++;
        this.utteranceSources.set(utteranceId, 'local');
        this.streamPlayer.beginUtterance(utteranceId, 'local', 24000);

        let started = false;
        let endedCalled = false;

        const notifyEndOnce = () => {
            if (endedCalled) return;
            endedCalled = true;
            options.onEnd?.();
        };

        try {
            const { Channel, invoke } = await import('@tauri-apps/api/core');
            const onAudioChunk = new Channel<number[]>();

            onAudioChunk.onmessage = (samples: number[]) => {
                if (epoch !== this.speechEpoch) return; // Barge-in aborted
                if (!started) {
                    started = true;
                    options.onStart?.();
                }
                this.enqueueFloat32Chunk(utteranceId, samples, 24000, options.sessionId);
            };

            await invoke('stream_local_tts', {
                text: cleanText,
                voice: options.voice || 'Easton',
                utteranceId,
                onAudioChunk,
            });

            if (epoch !== this.speechEpoch) {
                notifyEndOnce();
                return;
            }

            this.finishUtterance(utteranceId);
            const drainWaitMs = Math.max(2500, this.streamPlayer.getEstimatedRemainingMs() + 1500);
            await this.streamPlayer.waitForDrain(utteranceId, drainWaitMs);
            notifyEndOnce();
        } catch (err: any) {
            if (epoch !== this.speechEpoch) {
                notifyEndOnce();
                return;
            }
            const errObj = err instanceof Error ? err : new Error(String(err));
            console.error('[UnifiedAudioPlayer] Local TTS streaming failed:', errObj);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-voice-tts-error', {
                    detail: { message: errObj.message, utteranceId },
                }));
            }
            options.onError?.(errObj);
            notifyEndOnce();
            throw errObj;
        } finally {
            this.activeStreamCount = Math.max(0, this.activeStreamCount - 1);
        }
    }

    public stopLocal(markUtteranceCanceled?: string): void {
        this.speechEpoch++;
        if (this.activeAbortController) {
            try { this.activeAbortController.abort(); } catch {}
            this.activeAbortController = null;
        }
        const cancelTarget = markUtteranceCanceled || this.activeUtteranceId || undefined;
        if (cancelTarget) {
            this.canceledUtteranceIds.add(cancelTarget);
        }
        this.streamPlayer.stopImmediate(true);
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-voice-agent-audio-end', {
                detail: { source: 'local', canceled: true, utteranceId: cancelTarget },
            }));
            void import('@tauri-apps/api/core')
                .then(({ invoke }) => invoke('cancel_local_tts', { utteranceId: cancelTarget }))
                .catch(() => {});
        }
    }

    public stopAndCancelCloud(sessionId?: string | null): void {
        const sid = (sessionId && sessionId.trim()) || this.currentSessionId;
        const hadActiveAudio = this.isPlaying();
        this.stopLocal();
        if (sid) {
            void import('../adk/adkClient')
                .then(({ adkClient }) => adkClient.cancelCloudTTS(sid))
                .catch((err) => {
                    if (hadActiveAudio) {
                        console.warn('[CloudAudioPlayer] Cancel TTS request failed:', err);
                    }
                });
        }
    }

    /**
     * Instantly silences all active speech across both Cloud SSE and Local on-device Rust streams.
     */
    public stopAndCancelAll(sessionId?: string | null): void {
        this.stopAndCancelCloud(sessionId);
    }
}

export const cloudAudioPlayer = new CloudAudioPlayer();
export const unifiedAudioPlayer = cloudAudioPlayer;
