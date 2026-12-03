/**
 * pcmStreamPlayer.ts
 *
 * Glitch-free continuous PCM audio stream engine backed by an AudioWorklet ring buffer
 * (with a de-clicked coalescing AudioBufferSourceNode fallback for non-Worklet hosts).
 *
 * Eliminates:
 * 1. Premature gap-injection (`nextStartTime < now + 0.02` tearing open silence holes mid-stream)
 * 2. Hard waveform step impulses ("clicks / high notes") via raised-cosine edge de-clicking
 * 3. Mid-sentence buffer starvation on CPU TTS via adaptive RTF-aware pre-roll buffering
 * 4. Per-chunk resampler state resets across discrete AudioBufferSourceNodes
 */

export type PcmStreamMode = 'local' | 'cloud';

export interface AdaptivePrebufferInput {
    mode: PcmStreamMode;
    bufferedAudioMs: number;
    elapsedMs: number;
    elapsedSinceFirstChunkMs: number;
    firstChunkAudioMs: number;
    chunkCount: number;
    streamEnded: boolean;
}

export function shouldFlushAdaptivePrebuffer(input: AdaptivePrebufferInput): boolean {
    if (input.streamEnded) return true;
    if (input.bufferedAudioMs <= 0) return false;

    if (input.mode === 'cloud') {
        return input.bufferedAudioMs >= 160;
    }

    // Local CPU TTS (Phonon 31M):
    // Short/medium utterances often arrive as 80ms early frames while the decoder warms up.
    // Wait for at least 360ms before starting playback so we never trickle out 80ms and starve.
    const MIN_LOCAL_PREBUFFER_MS = 360;
    const MAX_LOCAL_PREBUFFER_MS = 2600;

    if (input.bufferedAudioMs < MIN_LOCAL_PREBUFFER_MS) return false;
    if (input.bufferedAudioMs >= MAX_LOCAL_PREBUFFER_MS) return true;

    const overallRtf = input.elapsedMs / Math.max(1, input.bufferedAudioMs);
    if (overallRtf <= 0.88) return true;

    // If initial conditioning added startup delay on chunk 0, check steady-state pace after chunk 0
    const audioAfterFirst = input.bufferedAudioMs - input.firstChunkAudioMs;
    if (input.chunkCount >= 3 && input.bufferedAudioMs >= 560 && audioAfterFirst >= 320) {
        const recentRtf = input.elapsedSinceFirstChunkMs / Math.max(1, audioAfterFirst);
        if (recentRtf <= 0.88) return true;
    }

    return false;
}

export function applyRaisedCosineFadeIn(samples: Float32Array, fadeSamples = 128): void {
    const n = Math.min(fadeSamples, samples.length);
    if (n <= 1) return;
    for (let i = 0; i < n; i++) {
        const gain = 0.5 * (1 - Math.cos((Math.PI * i) / n));
        samples[i] *= gain;
    }
}

export function mergeFloat32Chunks(chunks: Float32Array[], totalSamples: number): Float32Array {
    if (chunks.length === 1 && chunks[0].length === totalSamples) {
        return chunks[0];
    }
    const out = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

interface UtteranceBufferState {
    id: string;
    mode: PcmStreamMode;
    sampleRate: number;
    startedPerfMs: number;
    firstChunkPerfMs: number | null;
    firstChunkAudioMs: number;
    chunkCount: number;
    prebufferChunks: Float32Array[];
    prebufferSamples: number;
    flushedToOutput: boolean;
    streamEnded: boolean;
    drained: boolean;
    emittedAudioStart: boolean;
}

export interface PcmStreamPlayerCallbacks {
    onAudioStart?: (source: PcmStreamMode, utteranceId: string) => void;
    onAudioEnd?: (source: PcmStreamMode, utteranceId: string) => void;
}

export class PcmStreamPlayer {
    private ctx: AudioContext | null = null;
    private workletNode: AudioWorkletNode | null = null;
    private workletState: 'idle' | 'loading' | 'ready' | 'unsupported' = 'idle';
    private workletInitPromise: Promise<void> | null = null;

    private fallbackSources = new Set<AudioBufferSourceNode>();
    private fallbackNextStartTime = 0;

    private currentUtterance: UtteranceBufferState | null = null;
    private flushPendingPromise: Promise<void> | null = null;
    private drainWaiters = new Map<string, Array<() => void>>();
    private callbacks: PcmStreamPlayerCallbacks;

    constructor(callbacks: PcmStreamPlayerCallbacks = {}) {
        this.callbacks = callbacks;
    }

    public ensureContext(sampleRate = 24000): AudioContext | null {
        if (typeof window === 'undefined') return null;
        if (!this.ctx || this.ctx.state === 'closed') {
            const Ctx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!Ctx) return null;
            this.ctx = new Ctx({ sampleRate: sampleRate || 24000 });
            this.workletNode = null;
            this.workletState = 'idle';
            this.workletInitPromise = null;
            this.fallbackNextStartTime = 0;
        }
        if (this.ctx.state === 'suspended') {
            void this.ctx.resume().catch(() => {});
        }
        if (this.workletState === 'idle') {
            void this.ensureWorklet(this.ctx);
        }
        return this.ctx;
    }

    public unlock(sampleRate = 24000): void {
        const ctx = this.ensureContext(sampleRate);
        if (ctx && ctx.state === 'suspended') {
            void ctx.resume().catch(() => {});
        }
    }

    public getCurrentTime(): number {
        return this.ctx?.currentTime || 0;
    }

    public getEstimatedRemainingMs(): number {
        const u = this.currentUtterance;
        if (!u) return 0;
        const bufferedMs = (u.prebufferSamples / Math.max(1, u.sampleRate)) * 1000;
        const fallbackRemainingMs =
            this.ctx && this.fallbackNextStartTime > this.ctx.currentTime
                ? (this.fallbackNextStartTime - this.ctx.currentTime) * 1000
                : 0;
        return Math.max(bufferedMs, fallbackRemainingMs, u.flushedToOutput && !u.drained ? 1200 : 0);
    }

    public isActive(): boolean {
        if (this.fallbackSources.size > 0) return true;
        const u = this.currentUtterance;
        return Boolean(u && !u.drained);
    }

    private ensureWorklet(ctx: AudioContext): Promise<void> {
        if (this.workletState === 'ready' || this.workletState === 'unsupported') {
            return Promise.resolve();
        }
        if (this.workletInitPromise) return this.workletInitPromise;

        if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet?.addModule) {
            this.workletState = 'unsupported';
            return Promise.resolve();
        }

        this.workletState = 'loading';
        this.workletInitPromise = ctx.audioWorklet
            .addModule('/pcm-stream-worklet.js')
            .then(() => {
                if (this.ctx !== ctx || ctx.state === 'closed') return;
                const node = new AudioWorkletNode(ctx, 'arc-pcm-stream-processor', {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [1],
                });
                node.port.onmessage = (ev: MessageEvent<{ type?: string; utteranceId?: string }>) => {
                    if (ev.data?.type === 'drained' && ev.data.utteranceId) {
                        this.handleDrained(ev.data.utteranceId);
                    }
                };
                node.connect(ctx.destination);
                this.workletNode = node;
                this.workletState = 'ready';
            })
            .catch(() => {
                this.workletNode = null;
                this.workletState = 'unsupported';
            });

        return this.workletInitPromise;
    }

    public beginUtterance(utteranceId: string, mode: PcmStreamMode, sampleRate = 24000): void {
        const ctx = this.ensureContext(sampleRate);
        if (!ctx) return;

        if (this.currentUtterance && this.currentUtterance.id !== utteranceId) {
            this.stopImmediate(false);
        }

        this.currentUtterance = {
            id: utteranceId,
            mode,
            sampleRate: sampleRate || 24000,
            startedPerfMs: performance.now(),
            firstChunkPerfMs: null,
            firstChunkAudioMs: 0,
            chunkCount: 0,
            prebufferChunks: [],
            prebufferSamples: 0,
            flushedToOutput: false,
            streamEnded: false,
            drained: false,
            emittedAudioStart: false,
        };
    }

    public enqueueFloat32(
        utteranceId: string,
        samples: Float32Array,
        mode: PcmStreamMode,
        sampleRate = 24000
    ): void {
        if (!samples || samples.length === 0) return;
        const ctx = this.ensureContext(sampleRate);
        if (!ctx) return;

        if (!this.currentUtterance || this.currentUtterance.id !== utteranceId) {
            this.beginUtterance(utteranceId, mode, sampleRate);
        }

        const u = this.currentUtterance!;
        const nowPerf = performance.now();
        if (u.firstChunkPerfMs === null) {
            u.firstChunkPerfMs = nowPerf;
            u.firstChunkAudioMs = (samples.length / u.sampleRate) * 1000;
        }
        u.chunkCount += 1;

        // Copy if view shares a larger backing buffer so transfer/ownership stays clean
        const chunk =
            samples.byteOffset === 0 && samples.byteLength === samples.buffer.byteLength
                ? samples
                : new Float32Array(samples);

        u.prebufferChunks.push(chunk);
        u.prebufferSamples += chunk.length;

        if (!u.flushedToOutput) {
            const bufferedAudioMs = (u.prebufferSamples / u.sampleRate) * 1000;
            const elapsedMs = nowPerf - u.startedPerfMs;
            const elapsedSinceFirstChunkMs =
                u.firstChunkPerfMs !== null ? nowPerf - u.firstChunkPerfMs : 0;

            const shouldFlush = shouldFlushAdaptivePrebuffer({
                mode: u.mode,
                bufferedAudioMs,
                elapsedMs,
                elapsedSinceFirstChunkMs,
                firstChunkAudioMs: u.firstChunkAudioMs,
                chunkCount: u.chunkCount,
                streamEnded: u.streamEnded,
            });

            if (!shouldFlush) return;
        }

        void this.flushUtteranceBuffer(u);
    }

    public finishUtterance(utteranceId: string): void {
        const u = this.currentUtterance;
        if (!u || u.id !== utteranceId) {
            this.resolveDrainWaiters(utteranceId);
            return;
        }
        u.streamEnded = true;
        if (u.prebufferSamples > 0) {
            void this.flushUtteranceBuffer(u);
            return;
        }
        if (u.flushedToOutput) {
            if (this.workletState === 'ready' && this.workletNode) {
                this.workletNode.port.postMessage({ type: 'end', utteranceId });
            } else if (this.fallbackSources.size === 0) {
                this.handleDrained(utteranceId);
            }
            return;
        }
        this.handleDrained(utteranceId);
    }

    public waitForDrain(utteranceId: string, timeoutMs = 15000): Promise<void> {
        const u = this.currentUtterance;
        if (!u || u.id !== utteranceId || u.drained) {
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve();
            };
            const list = this.drainWaiters.get(utteranceId) || [];
            list.push(finish);
            this.drainWaiters.set(utteranceId, list);
            const timer = setTimeout(finish, Math.max(500, timeoutMs));
        });
    }

    public stopImmediate(notifyDrain = true): void {
        const activeId = this.currentUtterance?.id || null;
        if (this.currentUtterance) {
            this.currentUtterance.prebufferChunks = [];
            this.currentUtterance.prebufferSamples = 0;
            this.currentUtterance.drained = true;
            this.currentUtterance = null;
        }
        if (this.workletNode) {
            try {
                this.workletNode.port.postMessage({ type: 'clear' });
            } catch {}
        }
        for (const src of this.fallbackSources) {
            try {
                src.stop();
                src.disconnect();
            } catch {}
        }
        this.fallbackSources.clear();
        this.fallbackNextStartTime = this.ctx ? this.ctx.currentTime : 0;

        if (notifyDrain && activeId) {
            this.resolveDrainWaiters(activeId);
        }
    }

    private async flushUtteranceBuffer(u: UtteranceBufferState): Promise<void> {
        if (this.currentUtterance !== u) return;
        const ctx = this.ensureContext(u.sampleRate);
        if (!ctx) return;

        if (this.flushPendingPromise) {
            await this.flushPendingPromise;
            if (this.currentUtterance !== u) return;
        }

        const runFlush = async () => {
            if (this.workletState === 'loading' && this.workletInitPromise) {
                await this.workletInitPromise;
            }
            if (ctx.state === 'suspended') {
                try {
                    await ctx.resume();
                } catch {}
            }
            if (this.currentUtterance !== u) return;
            if (u.prebufferSamples === 0) {
                if (u.streamEnded) {
                    if (this.workletState === 'ready' && this.workletNode) {
                        this.workletNode.port.postMessage({ type: 'end', utteranceId: u.id });
                    } else if (this.fallbackSources.size === 0) {
                        this.handleDrained(u.id);
                    }
                }
                return;
            }

            const chunks = u.prebufferChunks;
            const totalSamples = u.prebufferSamples;
            u.prebufferChunks = [];
            u.prebufferSamples = 0;

            const isFirstFlush = !u.flushedToOutput;
            u.flushedToOutput = true;

            if (!u.emittedAudioStart) {
                u.emittedAudioStart = true;
                this.callbacks.onAudioStart?.(u.mode, u.id);
            }

            if (this.workletState === 'ready' && this.workletNode) {
                if (isFirstFlush) {
                    this.workletNode.port.postMessage({
                        type: 'start',
                        utteranceId: u.id,
                        inputRate: u.sampleRate,
                    });
                }
                const merged = mergeFloat32Chunks(chunks, totalSamples);
                this.workletNode.port.postMessage(
                    { type: 'push', utteranceId: u.id, samples: merged },
                    [merged.buffer]
                );
                if (u.streamEnded) {
                    this.workletNode.port.postMessage({ type: 'end', utteranceId: u.id });
                }
                return;
            }

            // Fallback path when AudioWorklet is unavailable (e.g. jsdom / restricted WebView)
            this.scheduleFallbackBuffer(ctx, u, mergeFloat32Chunks(chunks, totalSamples));
        };

        const p = runFlush();
        this.flushPendingPromise = p;
        try {
            await p;
        } finally {
            if (this.flushPendingPromise === p) {
                this.flushPendingPromise = null;
            }
        }
    }

    private scheduleFallbackBuffer(
        ctx: AudioContext,
        u: UtteranceBufferState,
        merged: Float32Array
    ): void {
        if (this.currentUtterance !== u || merged.length === 0) return;

        const now = ctx.currentTime;
        const underrun = this.fallbackNextStartTime <= now + 0.002;
        if (underrun) {
            applyRaisedCosineFadeIn(merged, 128);
            this.fallbackNextStartTime = now + 0.03;
        }

        const audioBuf = ctx.createBuffer(1, merged.length, u.sampleRate || 24000);
        audioBuf.copyToChannel(merged, 0);

        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(ctx.destination);

        const startAt = this.fallbackNextStartTime;
        this.fallbackNextStartTime = startAt + audioBuf.duration;

        this.fallbackSources.add(src);
        src.onended = () => {
            this.fallbackSources.delete(src);
            if (
                this.fallbackSources.size === 0 &&
                this.currentUtterance?.id === u.id &&
                u.streamEnded &&
                u.prebufferSamples === 0
            ) {
                this.handleDrained(u.id);
            }
        };
        src.start(startAt);
    }

    private handleDrained(utteranceId: string): void {
        const u = this.currentUtterance;
        if (u && u.id === utteranceId) {
            if (u.drained) return;
            u.drained = true;
            const mode = u.mode;
            this.currentUtterance = null;
            this.callbacks.onAudioEnd?.(mode, utteranceId);
        }
        this.resolveDrainWaiters(utteranceId);
    }

    private resolveDrainWaiters(utteranceId: string): void {
        const waiters = this.drainWaiters.get(utteranceId);
        if (!waiters) return;
        this.drainWaiters.delete(utteranceId);
        for (const fn of waiters) {
            try {
                fn();
            } catch {}
        }
    }
}
