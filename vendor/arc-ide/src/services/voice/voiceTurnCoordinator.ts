/**
 * voiceTurnCoordinator.ts
 *
 * LIVEKIT-GRADE ADAPTIVE TURN-ENDPOINTING & RING-BUFFER COORDINATOR
 * -----------------------------------------------------------------
 * Solves three critical real-time voice pipeline races:
 * 1. Pre-Speech Ring Buffer (`MAX_PRE_SPEECH_CHUNKS = 3`, ~384ms @ 128ms chunks):
 *    Prevents clipping the opening consonant/syllable before VAD flips `isSpeaking = true`.
 * 2. Monotonic Epoch Guard (`evalSeq` incremented on BOTH speech-start AND stop/mute/commit):
 *    Guarantees slow in-flight STT / Decision API requests CANNOT commit stale fragments
 *    if the user resumes talking while STT/HTTP is in flight.
 * 3. Adaptive Multi-Stage Endpointing Timer (`550ms -> ~2.2s -> ~3.9s -> 5.8s max ceiling`):
 *    Honors Decision Model `ended: false` verdicts cleanly without committing at 1.5s,
 *    while scheduling follow-up checks up to `MAX_ENDPOINTING_DELAY_MS` so Echo NEVER hangs.
 */

import {
    mergeUtteranceFragments,
    MIN_ENDPOINTING_DELAY_MS,
    resolveMaxEndpointingDelayMs,
    TurnEndDetector,
    TurnEndEvaluation,
    TurnEndEvaluateOptions,
} from './turnEndDetector';

export const DEFAULT_PRE_SPEECH_CHUNKS = 3; // 3 * 128ms = ~384ms LiveKit prefix padding

export interface CoordinatorCommitPayload {
    text: string;
    evaluation: TurnEndEvaluation;
}

export interface CoordinatorHandlers {
    onCommit: (payload: CoordinatorCommitPayload) => void;
    onHold?: (pendingText: string, evaluation: TurnEndEvaluation) => void;
    onDiscard?: (evaluation: TurnEndEvaluation) => void;
    onLog?: (message: string) => void;
    evaluateTurnEnd?: typeof TurnEndDetector.evaluateTurnEnd;
    getContext?: () => TurnEndEvaluateOptions | undefined;
    isBlocked?: () => boolean;
}

export function mergePcmUint8Chunks(chunks: Uint8Array[]): Uint8Array {
    let totalLen = 0;
    for (const c of chunks) totalLen += c.byteLength;
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
    }
    return merged;
}

export class VoiceTurnCoordinator {
    private preSpeechRing: Uint8Array[] = [];
    private activeChunks: Uint8Array[] = [];
    private pendingText = '';
    private isSpeaking = false;
    private lastSpeechAtMs = 0;
    private evalSeq = 0;
    private turnGeneration = 0;
    private pendingTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly maxPreSpeechChunks: number;

    constructor(maxPreSpeechChunks: number = DEFAULT_PRE_SPEECH_CHUNKS) {
        this.maxPreSpeechChunks = Math.max(1, Math.min(6, maxPreSpeechChunks));
    }

    public getEpoch(): number {
        return this.evalSeq;
    }

    public getTurnGeneration(): number {
        return this.turnGeneration;
    }

    public getIsSpeaking(): boolean {
        return this.isSpeaking;
    }

    public getPendingText(): string {
        return this.pendingText;
    }

    public getLastSpeechAtMs(): number {
        return this.lastSpeechAtMs;
    }

    public getActiveChunksSnapshot(): Uint8Array[] {
        return [...this.activeChunks];
    }

    public getActiveChunkCount(): number {
        return this.activeChunks.length;
    }

    public clearTimer(): void {
        if (this.pendingTimer) {
            clearTimeout(this.pendingTimer);
            this.pendingTimer = null;
        }
    }

    /** Push a silent frame into the rolling prefix-padding ring buffer. */
    public pushPreSpeechFrame(chunk: Uint8Array): void {
        this.preSpeechRing.push(chunk);
        if (this.preSpeechRing.length > this.maxPreSpeechChunks) {
            this.preSpeechRing.shift();
        }
    }

    /**
     * Marks speech onset/continuation.
     * Incrementing `evalSeq` on speech start immediately invalidates any in-flight
     * async STT / Decision API Promise so partial fragments never commit over live speech.
     */
    public onSpeechFrame(chunk: Uint8Array, isTransitionIntoSpeech: boolean, nowMs: number = Date.now()): void {
        this.lastSpeechAtMs = nowMs;
        this.clearTimer();

        if (isTransitionIntoSpeech || !this.isSpeaking) {
            this.evalSeq += 1;
            this.isSpeaking = true;
            // Prepend rolling pre-speech frames so opening phonemes aren't clipped
            this.activeChunks = [...this.preSpeechRing, chunk];
            this.preSpeechRing = [];
            return;
        }

        this.activeChunks.push(chunk);
    }

    /** Pops captured speech chunks when post-speech VAD silence threshold triggers. */
    public popUtteranceChunksOnSilence(): { evalSeq: number; turnGeneration: number; chunks: Uint8Array[] } {
        this.isSpeaking = false;
        const chunks = [...this.activeChunks];
        this.activeChunks = [];
        const seq = ++this.evalSeq;
        return { evalSeq: seq, turnGeneration: this.turnGeneration, chunks };
    }

    /** Full reset on mute, pause, close, or unmount. */
    public reset(): void {
        this.clearTimer();
        this.evalSeq += 1;
        this.turnGeneration += 1;
        this.isSpeaking = false;
        this.pendingText = '';
        this.activeChunks = [];
        this.preSpeechRing = [];
        this.lastSpeechAtMs = 0;
    }

    /**
     * Preserves an async STT fragment that arrived after the user already resumed speaking
     * in the same conversational turn, preventing split-sentence data loss.
     */
    public stashLateFragment(spokenFragment: string, expectedTurnGeneration: number): void {
        if (expectedTurnGeneration !== this.turnGeneration) return;
        const clean = spokenFragment.trim();
        if (!clean) return;
        this.pendingText = mergeUtteranceFragments(this.pendingText, clean);
    }

    /**
     * Evaluates newly transcribed text stitched onto any held pending fragment,
     * committing when complete OR scheduling adaptive re-checks up to the 5.8s ceiling.
     * If a false-positive click/noise burst produced an empty STT transcript while a
     * pending fragment is held, re-arms the endpointing loop so the turn never orphans.
     */
    public async handleTranscribedSegment(
        spokenFragment: string,
        evalSeqAtStart: number,
        handlers: CoordinatorHandlers,
        nowMs: number = Date.now()
    ): Promise<TurnEndEvaluation | null> {
        const clean = (spokenFragment || '').trim();
        if (clean) {
            // ALWAYS merge incoming fragment into pendingText first so user speech
            // is NEVER lost, even if evalSeq changed or the user is speaking!
            this.pendingText = mergeUtteranceFragments(this.pendingText, clean);
        }

        if (this.isInvalidated(evalSeqAtStart, handlers)) {
            return null;
        }

        const mergedText = this.pendingText;
        if (!mergedText) {
            return null;
        }

        const silenceDurationMs =
            this.lastSpeechAtMs > 0
                ? Math.max(MIN_ENDPOINTING_DELAY_MS, nowMs - this.lastSpeechAtMs)
                : MIN_ENDPOINTING_DELAY_MS;

        return this.runEvaluationStep(mergedText, silenceDurationMs, evalSeqAtStart, handlers);
    }

    /** Re-arms endpointing if a tiny non-speech click popped <2 chunks while text is pending. */
    public async resumePendingAfterNoise(
        evalSeqAtStart: number,
        handlers: CoordinatorHandlers,
        nowMs: number = Date.now()
    ): Promise<TurnEndEvaluation | null> {
        const held = this.pendingText.trim();
        if (!held || this.isInvalidated(evalSeqAtStart, handlers)) {
            return null;
        }
        const silenceDurationMs =
            this.lastSpeechAtMs > 0
                ? Math.max(MIN_ENDPOINTING_DELAY_MS, nowMs - this.lastSpeechAtMs)
                : MIN_ENDPOINTING_DELAY_MS;
        return this.runEvaluationStep(held, silenceDurationMs, evalSeqAtStart, handlers);
    }

    private isInvalidated(expectedSeq: number, handlers: CoordinatorHandlers): boolean {
        if (expectedSeq !== this.evalSeq) return true;
        if (this.isSpeaking) return true;
        if (handlers.isBlocked?.()) return true;
        return false;
    }

    private async runEvaluationStep(
        candidateText: string,
        silenceDurationMs: number,
        expectedSeq: number,
        handlers: CoordinatorHandlers
    ): Promise<TurnEndEvaluation | null> {
        const evalFn = handlers.evaluateTurnEnd ?? TurnEndDetector.evaluateTurnEnd;
        const ctxOptions = handlers.getContext?.();
        const ceilingMs = resolveMaxEndpointingDelayMs(ctxOptions?.maxEndpointingDelayMs);

        let evaluation: TurnEndEvaluation;
        try {
            evaluation = await evalFn(candidateText, silenceDurationMs, ctxOptions);
        } catch (err: any) {
            if (this.isInvalidated(expectedSeq, handlers)) return null;
            // Guarantee progress if evaluation itself rejects unexpectedly near ceiling
            if (silenceDurationMs >= ceilingMs) {
                const fallbackEval: TurnEndEvaluation = {
                    ended: true,
                    confidence: 0.65,
                    source: 'max_ceiling_timeout',
                    reason: `Ceiling recovery after evaluator error (${err?.message || 'unknown'})`,
                    cleanedText: candidateText,
                    ceilingMs,
                };
                this.pendingText = '';
                this.clearTimer();
                this.evalSeq += 1;
                this.turnGeneration += 1;
                handlers.onCommit({ text: candidateText, evaluation: fallbackEval });
                return fallbackEval;
            }
            const nextDelay = Math.min(1800, Math.max(250, ceilingMs - silenceDurationMs));
            evaluation = {
                ended: false,
                confidence: 0.6,
                source: 'fallback_heuristic',
                reason: `Evaluator error, holding safely: ${err?.message || 'unknown'}`,
                cleanedText: candidateText,
                nextCheckDelayMs: nextDelay,
                ceilingMs,
            };
        }

        if (this.isInvalidated(expectedSeq, handlers)) {
            return null;
        }

        handlers.onLog?.(
            `[TurnEnd] ended=${evaluation.ended} (${(evaluation.confidence * 100).toFixed(0)}%, silence=${Math.round(silenceDurationMs)}ms/${evaluation.ceilingMs}ms, via ${evaluation.source}) - ${evaluation.reason}`
        );

        if (evaluation.ended) {
            this.clearTimer();
            this.pendingText = '';
            this.evalSeq += 1;
            this.turnGeneration += 1;

            if (evaluation.shouldDiscard || !evaluation.cleanedText) {
                handlers.onDiscard?.(evaluation);
            } else {
                handlers.onCommit({
                    text: evaluation.cleanedText,
                    evaluation,
                });
            }
            return evaluation;
        }

        // Decision Model says incomplete -> buffer & schedule next adaptive check up to 5.8s ceiling
        this.pendingText = evaluation.cleanedText || candidateText;
        handlers.onHold?.(this.pendingText, evaluation);

        const remainingMs = Math.max(150, evaluation.ceilingMs - silenceDurationMs);
        const waitMs = Math.max(200, Math.min(evaluation.nextCheckDelayMs ?? 1700, remainingMs));

        this.clearTimer();
        this.pendingTimer = setTimeout(() => {
            this.pendingTimer = null;
            if (this.isInvalidated(expectedSeq, handlers)) return;
            const held = this.pendingText.trim();
            if (!held) return;

            const elapsedSilenceMs =
                this.lastSpeechAtMs > 0
                    ? Math.max(silenceDurationMs + waitMs, Date.now() - this.lastSpeechAtMs)
                    : silenceDurationMs + waitMs;

            void this.runEvaluationStep(held, elapsedSilenceMs, expectedSeq, handlers);
        }, waitMs);

        return evaluation;
    }
}
