/**
 * turnEndDetector.ts
 *
 * LIVEKIT-GRADE END-OF-UTTERANCE (EOU) & TURN-END DETECTOR FOR ECHO AGENT
 * -------------------------------------------------------------------------
 * Architecture Contract (Mandatory for all future Voice / STT / TTS changes):
 * 1. Dual-Delay Endpointing Window:
 *    - `MIN_ENDPOINTING_DELAY_MS` (550ms): Fast commit ONLY when the Decision Model
 *      (or unambiguous short command heuristic) confirms high-confidence completion.
 *    - `MAX_ENDPOINTING_DELAY_MS` (5800ms / 5.8s): Hard upper ceiling so pauses mid-thought
 *      (1.5s - 5.5s) are patiently respected WITHOUT ever letting the session stall.
 * 2. Decision Model Authority (`/v1/decisions` -> `microsoft/microsoft-decision-1`):
 *    - NEVER force-commit an utterance at 1.5s when the Decision Model reports `incomplete`.
 *    - Instead, return `ended: false` with `nextCheckDelayMs` so the VoiceTurnCoordinator
 *      keeps buffering user continuations up to `MAX_ENDPOINTING_DELAY_MS`.
 * 3. Noise / Filler Suppression:
 *    - Pure hesitation sounds ("um", "uh", "hmm") never trigger an LLM turn on timeout;
 *      they wait cleanly in case speech follows, then discard at ceiling.
 */

import { z } from 'zod';
import { adkClient } from '../adk/adkClient';
import type { AdkDecisionRequest } from '../adk/client/adkTypes';

export const MIN_ENDPOINTING_DELAY_MS = 550;
export const DEFAULT_MAX_ENDPOINTING_DELAY_MS = 5800; // 5.8s patience ceiling (5-6s window)
export const MIN_ADAPTIVE_RECHECK_STEP_MS = 1400;
export const MAX_ADAPTIVE_RECHECK_STEP_MS = 1900;
export const DECISION_API_TIMEOUT_MS = 2400;

export type TurnEndSource =
    | 'decision_model'
    | 'fast_heuristic'
    | 'fallback_heuristic'
    | 'incomplete_hold'
    | 'max_ceiling_timeout'
    | 'noise_discard';

export interface TurnEndEvaluateOptions {
    /** Override max endpointing patience window (ms). Clamped to [3000, 10000]. */
    maxEndpointingDelayMs?: number;
    /** Most recent assistant spoken text so Decision Model knows if an answer was solicited. */
    recentAssistantPrompt?: string;
    /** Recent user turns for lightweight conversational context. */
    recentUserTurns?: string[];
    /** Override decision timeout (ms) for deterministic testing or slow networks. */
    decisionTimeoutMs?: number;
}

export interface TurnEndEvaluation {
    ended: boolean;
    confidence: number;
    source: TurnEndSource;
    reason: string;
    cleanedText: string;
    /** Suggested delay before next re-evaluation when ended === false. */
    nextCheckDelayMs?: number;
    /** True when the buffered noise/filler should be discarded instead of submitted. */
    shouldDiscard?: boolean;
    /** Raw complete probability from Decision Model (0..1) when available. */
    pComplete?: number;
    /** Effective max patience ceiling used for this evaluation (ms). */
    ceilingMs: number;
}

const TurnEndOptionsSchema = z
    .object({
        maxEndpointingDelayMs: z.number().finite().min(3000).max(10000).optional(),
        recentAssistantPrompt: z.string().max(400).optional(),
        recentUserTurns: z.array(z.string().max(300)).max(4).optional(),
        decisionTimeoutMs: z.number().finite().min(200).max(10000).optional(),
    })
    .optional();

const DecisionAnswerSchema = z.object({
    choice: z.string().optional(),
    noul: z.number().optional(),
    score: z.number().optional(),
    probabilities: z.record(z.string(), z.number()).optional(),
});

const DecisionResponseSchema = z.object({
    id: z.string().optional(),
    model: z.string().optional(),
    answers: z.record(z.string(), DecisionAnswerSchema).optional(),
    error: z.string().optional(),
});

const NOISE_MARKER_REGEX =
    /\[(?:blank_audio|inaudible|silence|music|noise|applause|laughter|cough)\]|\((?:blank_audio|inaudible|silence|music|noise)\)/gi;

const FILLER_WORDS = new Set([
    'um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'ahh', 'eh', 'hm', 'hmm', 'hmmm', 'mm', 'mhm',
]);

const FAST_COMPLETE_COMMANDS = new Set([
    'stop', 'cancel', 'abort', 'wait stop', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah',
    'ok', 'okay', 'got it', 'thanks', 'thank you', 'never mind', 'nevermind', 'continue',
    'go ahead', 'proceed', 'retry', 'done', 'hello', 'hi', 'hey echo', 'echo',
]);

const TRAILING_INCOMPLETE_TOKENS = new Set([
    // Conjunctions & subordinators
    'and', 'or', 'but', 'so', 'because', 'since', 'while', 'whereas', 'although', 'though',
    'unless', 'until', 'if', 'when', 'where', 'whether', 'then', 'plus',
    // Prepositions & particles leaving a clause open
    'for', 'to', 'with', 'from', 'about', 'into', 'onto', 'upon', 'between', 'through',
    'against', 'without', 'around', 'inside', 'outside', 'under', 'over', 'on', 'in', 'at', 'by', 'of',
    // Articles & demonstratives
    'the', 'a', 'an', 'my', 'your', 'our', 'their', 'these', 'those',
    // Hesitation words & fillers
    'um', 'umm', 'uh', 'uhh', 'er', 'erm', 'hmm', 'like', 'actually', 'basically',
]);

const TRAILING_INCOMPLETE_PHRASES = [
    'wait', 'hold on', 'let me', 'give me a second', 'one second', 'i mean', 'kind of', 'sort of',
    'such as', 'for example', 'as well as', 'instead of', 'make sure', 'can you', 'could you',
    'would you', 'how do i', 'what is the', 'check the', 'open the', 'set the', 'read the',
];

export function resolveMaxEndpointingDelayMs(overrideMs?: number): number {
    if (typeof overrideMs === 'number' && Number.isFinite(overrideMs)) {
        return Math.max(3000, Math.min(10000, Math.round(overrideMs)));
    }
    if (typeof localStorage !== 'undefined') {
        try {
            const stored = Number(localStorage.getItem('arc_voice_max_endpointing_ms'));
            if (Number.isFinite(stored) && stored >= 3000 && stored <= 10000) {
                return Math.round(stored);
            }
        } catch {
            // Ignore storage errors
        }
    }
    return DEFAULT_MAX_ENDPOINTING_DELAY_MS;
}

/** Strips STT artifacts and normalizes whitespace without destroying punctuation cues. */
export function cleanTranscript(raw: string): string {
    return (raw || '')
        .replace(NOISE_MARKER_REGEX, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripEdgePunctuation(token: string): string {
    return token.toLowerCase().replace(/^[^\w]+|[^\w]+$/g, '');
}

/** Returns true if text contains only filler words ("um", "uh", "hmm") or punctuation. */
export function isFillerOnlyTranscript(text: string): boolean {
    const cleaned = cleanTranscript(text);
    if (!cleaned) return true;
    const words = cleaned
        .split(/\s+/)
        .map(stripEdgePunctuation)
        .filter(Boolean);
    if (words.length === 0) return true;
    return words.every((w) => FILLER_WORDS.has(w));
}

/** Checks strong syntactic signals that the user paused mid-thought. */
export function hasTrailingIncompleteCue(text: string): boolean {
    const cleaned = cleanTranscript(text);
    if (!cleaned) return true;

    if (/(\.\.\.|[,:;—\-([{])$/.test(cleaned)) {
        return true;
    }

    const lowerNoPunct = cleaned
        .toLowerCase()
        .replace(/[.!?]+$/, '')
        .trim();
    if (!lowerNoPunct) return true;

    const words = lowerNoPunct.split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;

    const lastWord = stripEdgePunctuation(words[words.length - 1]);
    if (TRAILING_INCOMPLETE_TOKENS.has(lastWord)) {
        return true;
    }

    for (const phrase of TRAILING_INCOMPLETE_PHRASES) {
        if (lowerNoPunct === phrase || lowerNoPunct.endsWith(` ${phrase}`)) {
            return true;
        }
    }

    return false;
}

/**
 * Stitches a buffered partial utterance with a resumed speech fragment,
 * removing small 1-3 word overlaps caused by the VAD pre-speech ring buffer.
 */
export function mergeUtteranceFragments(previous: string, incoming: string): string {
    const prev = cleanTranscript(previous);
    const next = cleanTranscript(incoming);
    if (!prev) return next;
    if (!next) return prev;

    const prevWords = prev.split(/\s+/);
    const nextWords = next.split(/\s+/);
    const maxOverlap = Math.min(3, prevWords.length, nextWords.length);

    for (let overlap = maxOverlap; overlap >= 1; overlap--) {
        let matched = true;
        for (let i = 0; i < overlap; i++) {
            const a = stripEdgePunctuation(prevWords[prevWords.length - overlap + i]);
            const b = stripEdgePunctuation(nextWords[i]);
            if (!a || a !== b) {
                matched = false;
                break;
            }
        }
        if (matched) {
            const remainder = nextWords.slice(overlap).join(' ');
            return remainder ? `${prev} ${remainder}` : prev;
        }
    }

    return `${prev} ${next}`;
}

function computeNextCheckDelayMs(
    silenceDurationMs: number,
    ceilingMs: number,
    pComplete?: number
): number {
    const remaining = Math.max(0, ceilingMs - silenceDurationMs);
    if (remaining <= 250) {
        return Math.max(150, remaining);
    }

    // LiveKit-style adaptive cadence: closer to completion or nearer ceiling checks a bit sooner
    const normalizedComplete = typeof pComplete === 'number' ? Math.max(0, Math.min(1, pComplete)) : 0.3;
    const baseStep = Math.round(
        MAX_ADAPTIVE_RECHECK_STEP_MS - normalizedComplete * (MAX_ADAPTIVE_RECHECK_STEP_MS - MIN_ADAPTIVE_RECHECK_STEP_MS)
    );

    if (remaining <= baseStep + 450) {
        return remaining;
    }
    return baseStep;
}

function normalizeDecisionResult(raw: unknown): {
    choice: 'complete' | 'incomplete' | 'unknown';
    pComplete: number;
    pIncomplete: number;
} {
    const parsed = DecisionResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.answers) {
        return { choice: 'unknown', pComplete: 0.5, pIncomplete: 0.5 };
    }

    const ans =
        parsed.data.answers.turn_complete ??
        Object.values(parsed.data.answers)[0];
    if (!ans) {
        return { choice: 'unknown', pComplete: 0.5, pIncomplete: 0.5 };
    }

    const probs = ans.probabilities || {};
    const pCompleteRaw =
        typeof probs.complete === 'number'
            ? probs.complete
            : typeof ans.noul === 'number'
              ? ans.noul
              : undefined;
    const pIncompleteRaw =
        typeof probs.incomplete === 'number' ? probs.incomplete : undefined;

    const rawChoice = String(ans.choice || '').trim().toLowerCase();
    let choice: 'complete' | 'incomplete' | 'unknown' = 'unknown';
    if (rawChoice === 'complete') choice = 'complete';
    else if (rawChoice === 'incomplete') choice = 'incomplete';

    const pComplete =
        typeof pCompleteRaw === 'number'
            ? pCompleteRaw
            : choice === 'complete'
              ? 0.85
              : choice === 'incomplete'
                ? 0.2
                : 0.5;
    const pIncomplete =
        typeof pIncompleteRaw === 'number' ? pIncompleteRaw : 1 - pComplete;

    if (choice === 'unknown') {
        choice = pComplete >= 0.6 ? 'complete' : 'incomplete';
    }

    return { choice, pComplete, pIncomplete };
}

async function queryDecisionModelWithTimeout(
    request: AdkDecisionRequest,
    timeoutMs: number
): Promise<ReturnType<typeof normalizeDecisionResult>> {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
        const result = await Promise.race([
            adkClient.makeDecision(request),
            new Promise<never>((_, reject) => {
                timerId = setTimeout(
                    () => reject(new Error(`Decision API timeout after ${timeoutMs}ms`)),
                    timeoutMs
                );
            }),
        ]);
        return normalizeDecisionResult(result);
    } finally {
        if (timerId) clearTimeout(timerId);
    }
}

export class TurnEndDetector {
    /**
     * Evaluates whether a paused user utterance represents a completed turn.
     * Respects Decision Model `incomplete` judgements throughout normal pauses (1.5s - 5.5s)
     * and only forces resolution at `maxEndpointingDelayMs` (default 5800ms) so the
     * conversation can neither split mid-thought nor get permanently stuck.
     */
    public static async evaluateTurnEnd(
        utterance: string,
        silenceDurationMs: number,
        rawOptions?: TurnEndEvaluateOptions
    ): Promise<TurnEndEvaluation> {
        const parsedOpts = TurnEndOptionsSchema.safeParse(rawOptions);
        const options = parsedOpts.success ? parsedOpts.data : undefined;

        const ceilingMs = resolveMaxEndpointingDelayMs(options?.maxEndpointingDelayMs);
        const silenceMs = Math.max(0, Number.isFinite(silenceDurationMs) ? silenceDurationMs : 0);
        const cleaned = cleanTranscript(utterance);

        // Empty noise buffer -> discard immediately
        if (!cleaned) {
            return {
                ended: true,
                shouldDiscard: true,
                confidence: 1,
                source: 'noise_discard',
                reason: 'Empty or noise-only transcript discarded',
                cleanedText: '',
                ceilingMs,
            };
        }

        // Pure filler ("um", "uh", "hmm") -> wait politely up to ceiling, discard at ceiling
        if (isFillerOnlyTranscript(cleaned)) {
            if (silenceMs >= ceilingMs) {
                return {
                    ended: true,
                    shouldDiscard: true,
                    confidence: 0.98,
                    source: 'noise_discard',
                    reason: `Discarded filler-only hesitation ("${cleaned}") after ${Math.round(silenceMs)}ms ceiling`,
                    cleanedText: '',
                    ceilingMs,
                };
            }
            return {
                ended: false,
                confidence: 0.92,
                source: 'incomplete_hold',
                reason: `Holding pure hesitation filler ("${cleaned}") — waiting for user speech`,
                cleanedText: cleaned,
                nextCheckDelayMs: computeNextCheckDelayMs(silenceMs, ceilingMs, 0.1),
                ceilingMs,
            };
        }

        // Max ceiling guarantee (5.8s default): never leave the user stuck after long silence
        if (silenceMs >= ceilingMs) {
            return {
                ended: true,
                confidence: 0.95,
                source: 'max_ceiling_timeout',
                reason: `Max endpointing ceiling reached (${Math.round(silenceMs)}ms >= ${ceilingMs}ms) — committing turn`,
                cleanedText: cleaned,
                ceilingMs,
            };
        }

        // Ultra-fast short standalone commands after minimum silence (>= 450ms)
        const normalizedCommand = cleaned.toLowerCase().replace(/[.!?]+$/, '').trim();
        if (
            silenceMs >= Math.min(450, MIN_ENDPOINTING_DELAY_MS) &&
            FAST_COMPLETE_COMMANDS.has(normalizedCommand)
        ) {
            return {
                ended: true,
                confidence: 0.96,
                source: 'fast_heuristic',
                reason: `Matched standalone command ("${normalizedCommand}")`,
                cleanedText: cleaned,
                ceilingMs,
            };
        }

        const incompleteSyntaxCue = hasTrailingIncompleteCue(cleaned);
        const timeoutMs = options?.decisionTimeoutMs ?? DECISION_API_TIMEOUT_MS;

        const decisionPayload: AdkDecisionRequest = {
            state: {
                utterance: cleaned,
                silence_ms: Math.round(silenceMs),
                max_wait_ms: ceilingMs,
                has_incomplete_trailing_cue: incompleteSyntaxCue,
                recent_assistant_prompt: options?.recentAssistantPrompt || '',
                recent_user_turns: options?.recentUserTurns || [],
            },
            questions: {
                turn_complete: {
                    type: 'choice',
                    instructions:
                        'Voice assistant turn-end classification (LiveKit EOU style). Decide if the user finished speaking their full request/question, or paused mid-thought (thinking of a value, file, pin, or next clause). Wait if incomplete or ambiguous during pauses under max_wait_ms.',
                    criteria: {
                        complete:
                            'Complete standalone request, question, command, or answer where the user clearly finished their thought and expects the assistant to respond.',
                        incomplete:
                            'Truncated phrase, trailing conjunction/preposition/article, hesitation filler, or unfinished thought where the user is likely pausing briefly before continuing.',
                    },
                },
            },
        };

        try {
            const decision = await queryDecisionModelWithTimeout(decisionPayload, timeoutMs);

            // Safety guard: even if Decision Model leans slightly complete on a blatantly trailing
            // conjunction/preposition early on (< 3.8s), bias toward holding unless pComplete is decisive.
            const decisionComplete =
                decision.choice === 'complete' &&
                (!incompleteSyntaxCue || decision.pComplete >= 0.78 || silenceMs >= 3800);

            if (decisionComplete) {
                return {
                    ended: true,
                    confidence: decision.pComplete,
                    pComplete: decision.pComplete,
                    source: 'decision_model',
                    reason: `Decision Model confirmed turn complete (p=${(decision.pComplete * 100).toFixed(0)}%)`,
                    cleanedText: cleaned,
                    ceilingMs,
                };
            }

            // HONOR INCOMPLETE DECISION: Never send prematurely at 1.5s!
            const nextCheckDelayMs = computeNextCheckDelayMs(silenceMs, ceilingMs, decision.pComplete);
            return {
                ended: false,
                confidence: decision.pIncomplete,
                pComplete: decision.pComplete,
                source: 'decision_model',
                reason: `Decision Model held incomplete turn (choice=${decision.choice}, pComplete=${(decision.pComplete * 100).toFixed(0)}%, recheck in ${nextCheckDelayMs}ms)`,
                cleanedText: cleaned,
                nextCheckDelayMs,
                ceilingMs,
            };
        } catch (err: any) {
            // Network/offline fallback: preserve incomplete patience up to ceiling, never fake a 1.5s commit
            const errMsg = err?.message || 'Decision API unavailable';
            const wordCount = cleaned.split(/\s+/).length;
            const hasTerminalPunct = /[.?!]$/.test(cleaned);

            const canCommitFallback =
                !incompleteSyntaxCue &&
                ((hasTerminalPunct && silenceMs >= 950) ||
                    (wordCount >= 3 && silenceMs >= 2400));

            if (canCommitFallback) {
                return {
                    ended: true,
                    confidence: 0.72,
                    source: 'fallback_heuristic',
                    reason: `Fallback structural commit (${errMsg})`,
                    cleanedText: cleaned,
                    ceilingMs,
                };
            }

            const nextCheckDelayMs = computeNextCheckDelayMs(silenceMs, ceilingMs, incompleteSyntaxCue ? 0.15 : 0.4);
            return {
                ended: false,
                confidence: 0.7,
                source: 'fallback_heuristic',
                reason: `Fallback holding incomplete/uncertain speech (${errMsg}; recheck in ${nextCheckDelayMs}ms)`,
                cleanedText: cleaned,
                nextCheckDelayMs,
                ceilingMs,
            };
        }
    }
}
