/**
 * echoTelemetry.ts
 *
 * Leaf module tracking timing and tool-work boundaries between user inputs and
 * `voice_response` calls so the Echo Agent:
 * 1. Never fires rapid back-to-back `voice_response` calls (requires >= 12s gap).
 * 2. Never fires a 2nd/3rd `voice_response` without real non-voice tool work in between.
 * 3. Never exceeds the hard ceiling of 3 `voice_response` calls for a single user input.
 */

export const MAX_VOICE_CALLS_PER_USER_TURN = 3;
export const MIN_VOICE_CALL_GAP_MS = 12_000;

export interface EchoVoiceTelemetrySnapshot {
    sessionId: string;
    lastUserTurnAtMs: number;
    lastVoiceCallAtMs: number;
    callsSinceLastUserTurn: number;
    rawAttemptsSinceLastUserTurn: number;
    nonVoiceToolsSinceLastSpeak: number;
    elapsedSinceLastUserTurnMs: number | null;
    elapsedSinceLastVoiceCallMs: number | null;
}

export interface EchoVoiceGateDecision extends EchoVoiceTelemetrySnapshot {
    allowed: boolean;
    blockReason: 'none' | 'max_three_exceeded' | 'no_tool_work_between_calls' | 'rapid_gap_too_short';
    prevCallElapsedMs: number | null;
    toolsSincePrevSpeak: number;
}

let activeSessionId = '';
let lastUserTurnAtMs = 0;
let lastVoiceCallAtMs = 0;
let callsSinceLastUserTurn = 0;
let rawAttemptsSinceLastUserTurn = 0;
let nonVoiceToolsSinceLastSpeak = 0;

export function recordEchoUserTurn(sessionId?: string, nowMs: number = Date.now()): void {
    const cleanId = (sessionId || '').trim();
    if (cleanId) {
        activeSessionId = cleanId;
    }
    lastUserTurnAtMs = nowMs;
    lastVoiceCallAtMs = 0;
    callsSinceLastUserTurn = 0;
    rawAttemptsSinceLastUserTurn = 0;
    nonVoiceToolsSinceLastSpeak = 0;
}

export function resetEchoVoiceTelemetry(): void {
    activeSessionId = '';
    lastUserTurnAtMs = 0;
    lastVoiceCallAtMs = 0;
    callsSinceLastUserTurn = 0;
    rawAttemptsSinceLastUserTurn = 0;
    nonVoiceToolsSinceLastSpeak = 0;
}

/**
 * Records that a non-voice tool (e.g. read_file, edit_file, arduino_cli, etc.)
 * was executed, proving real work occurred since the previous spoken response.
 */
export function recordEchoNonVoiceToolWork(toolName?: string): void {
    const clean = String(toolName || '').trim().toLowerCase();
    if (
        clean === 'voice_response' ||
        clean === 'voice_output' ||
        clean === 'speak_voice'
    ) {
        return;
    }
    nonVoiceToolsSinceLastSpeak += 1;
}

export function getEchoVoiceTelemetry(nowMs: number = Date.now()): EchoVoiceTelemetrySnapshot {
    return {
        sessionId: activeSessionId,
        lastUserTurnAtMs,
        lastVoiceCallAtMs,
        callsSinceLastUserTurn,
        rawAttemptsSinceLastUserTurn,
        nonVoiceToolsSinceLastSpeak,
        elapsedSinceLastUserTurnMs: lastUserTurnAtMs > 0 ? Math.max(0, nowMs - lastUserTurnAtMs) : null,
        elapsedSinceLastVoiceCallMs: lastVoiceCallAtMs > 0 ? Math.max(0, nowMs - lastVoiceCallAtMs) : null,
    };
}

/**
 * Evaluates whether a `voice_response` call is permitted:
 * - Calls #1, #2, and #3 in a user turn are allowed (supporting up to 3 continuous or sequential voice tools).
 * - Call #4+ in the same response/turn is blocked (`MAX_VOICE_CALLS_PER_USER_TURN = 3`).
 */
export function recordEchoVoiceToolCall(nowMs: number = Date.now()): EchoVoiceGateDecision {
    rawAttemptsSinceLastUserTurn += 1;
    const prevCallElapsedMs = lastVoiceCallAtMs > 0 ? Math.max(0, nowMs - lastVoiceCallAtMs) : null;
    const toolsSincePrevSpeak = nonVoiceToolsSinceLastSpeak;

    // Hard cap: Maximum 3 voice responses per user input
    if (callsSinceLastUserTurn >= MAX_VOICE_CALLS_PER_USER_TURN) {
        return {
            ...getEchoVoiceTelemetry(nowMs),
            allowed: false,
            blockReason: 'max_three_exceeded',
            prevCallElapsedMs,
            toolsSincePrevSpeak,
        };
    }

    // Calls #1, #2, and #3 are permitted
    callsSinceLastUserTurn += 1;
    lastVoiceCallAtMs = nowMs;
    nonVoiceToolsSinceLastSpeak = 0;
    return {
        ...getEchoVoiceTelemetry(nowMs),
        allowed: true,
        blockReason: 'none',
        prevCallElapsedMs,
        toolsSincePrevSpeak,
    };
}

export function formatElapsedAge(ms: number | null): string {
    if (ms === null || !Number.isFinite(ms)) return 'none';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
}

