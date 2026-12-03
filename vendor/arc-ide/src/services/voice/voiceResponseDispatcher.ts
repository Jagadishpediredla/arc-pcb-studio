/**
 * voiceResponseDispatcher.ts
 *
 * Shared dispatcher for `voice_response` / `voice_output` across tool executors and replay UI.
 * Routes default on-device speech exclusively to Phonon 31M (`cloudAudioPlayer.enqueueLocalSpeech`),
 * or Vertex Cloud TTS streaming when the user explicitly selects Cloud mode.
 */

import { cloudAudioPlayer } from './cloudAudioPlayer';
import { getStoredGoogleTtsSpeed, getStoredGoogleTtsVoice } from './cloudTtsPreferences';
import { getStoredLocalTtsVoice } from './localTtsPreferences';
import { isEchoAgentActive, isEchoSpeakerMuted } from './echoContextBuilder';
import { formatElapsedAge, recordEchoVoiceToolCall } from './echoTelemetry';
import { shouldRequestCloudTTS } from './voiceCapability';

export interface VoiceResponseDispatchArgs {
    message?: string;
    text?: string;
    speaker_id?: number;
    speed?: number;
    session_id?: string;
    tts_voice?: string;
    tts_speed?: number;
    server_tts_handled?: boolean;
}

export interface VoiceResponseDispatchResult {
    ok: boolean;
    message: string;
    engine: 'cloud_sse_handled' | 'vertex-cloud-tts' | 'phonon-31m-streaming' | 'suppressed' | 'error';
    summaryText: string;
}

export function stopAllVoiceSpeech(sessionId?: string | null): void {
    try { cloudAudioPlayer.stopAndCancelAll(sessionId); } catch {}
}

/**
 * Strips markdown/code artifacts and shapes text into a natural human-spoken
 * sentence, completing the sentence cleanly without cutting off midway.
 */
export function clampSpokenMessage(raw: string): string {
    const cleaned = (raw || '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) {
        return '';
    }

    // Match the first complete sentence ending in . ! or ?
    const firstSentenceMatch = cleaned.match(/^[^.!?]+[.!?]/);
    const candidate = (firstSentenceMatch ? firstSentenceMatch[0] : cleaned).trim();

    if (candidate.length <= 180) {
        return /[.!?]$/.test(candidate) ? candidate : `${candidate}.`;
    }

    // If candidate itself exceeds 180 chars, find last complete word break
    const slice = candidate.slice(0, 160);
    const lastWordBreak = slice.lastIndexOf(' ');
    const trimmed = (lastWordBreak > 30 ? slice.slice(0, lastWordBreak) : slice).replace(/[,;:\s]+$/, '');
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function dispatchEchoSpeech(args: VoiceResponseDispatchArgs = {}): VoiceResponseDispatchResult {
    if (!isEchoAgentActive()) {
        stopAllVoiceSpeech(args.session_id);
        return {
            ok: false,
            message: '',
            engine: 'suppressed',
            summaryText:
                'WARNING [BLOCKED - VOICE MUTED]: Echo Voice Mode is OFF. The user is now in normal coding mode. Do NOT call voice_response or speak in voice style anymore — reply normally with text, markdown, and code.',
        };
    }

    const rawMsg =
        typeof args.message === 'string' && args.message.trim()
            ? args.message
            : typeof args.text === 'string'
              ? args.text
              : '';
    const cleanMsg = clampSpokenMessage(rawMsg);
    if (!cleanMsg) {
        return {
            ok: false,
            message: '',
            engine: 'error',
            summaryText: 'Error: voice_response requires a non-empty message.',
        };
    }

    const timing = recordEchoVoiceToolCall();
    const telemetrySuffix = `[Telemetry: calls_since_user_input=${timing.callsSinceLastUserTurn}/3, attempts=${timing.rawAttemptsSinceLastUserTurn}, tools_since_prev_speak=${timing.toolsSincePrevSpeak}, last_user_input=${formatElapsedAge(timing.elapsedSinceLastUserTurnMs)}, prev_voice_call=${formatElapsedAge(timing.prevCallElapsedMs)}]`;

    if (!timing.allowed) {
        if (timing.blockReason === 'max_three_exceeded') {
            return {
                ok: false,
                message: cleanMsg,
                engine: 'suppressed',
                summaryText: `CRITICAL VIOLATION [MAX 3 VOICE RESPONSES REACHED]: You have already used the maximum 3 voice_response calls allowed for one user input. Do NOT call voice_response again — finish your response in text and end your turn. ${telemetrySuffix}`,
            };
        }
        if (timing.blockReason === 'no_tool_work_between_calls') {
            return {
                ok: false,
                message: cleanMsg,
                engine: 'suppressed',
                summaryText: `CRITICAL VIOLATION [DUPLICATE VOICE BLOCKED — NO TOOL WORK IN BETWEEN]: Never call voice_response back-to-back without completing heavy tool work in between. Finish your reply in text and wait for the user's next turn. ${telemetrySuffix}`,
            };
        }
        return {
            ok: false,
            message: cleanMsg,
            engine: 'suppressed',
            summaryText: `CRITICAL VIOLATION [RAPID VOICE BLOCKED — GAP TOO SHORT (${formatElapsedAge(timing.prevCallElapsedMs)} < 12s minimum gap)]: Never call voice_response rapidly or after a quick single tool. Between voice calls there MUST be a big gap (>=12s) after heavy tool work. Finish in text now. ${telemetrySuffix}`,
        };
    }

    const repeatGuidance =
        ` Rule: Default is 1 voice_response per user input (absolute max 3 ONLY across very long heavy tasks with >=12s gap and real tool work in between). Do NOT call voice_response rapidly or after single quick tools.`;

    const speechOptions: { speakerId?: number; speed?: number } = {};
    if (typeof args.speaker_id === 'number') speechOptions.speakerId = args.speaker_id;
    if (typeof args.speed === 'number') speechOptions.speed = args.speed;

    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-voice-agent-speaking', {
            detail: { message: cleanMsg, ...speechOptions },
        }));
    }

    if (isEchoSpeakerMuted() || cloudAudioPlayer.getIsMuted()) {
        stopAllVoiceSpeech(args.session_id);
        return {
            ok: true,
            message: cleanMsg,
            engine: 'suppressed',
            summaryText: `OK: Speaker is muted by user toggle; caption shown ("${cleanMsg.slice(0, 40)}..."). ${telemetrySuffix}${repeatGuidance}`,
        };
    }

    if (args.server_tts_handled) {
        return {
            ok: true,
            message: cleanMsg,
            engine: 'cloud_sse_handled',
            summaryText: `OK: Spoken via cloud voice "${cleanMsg.slice(0, 40)}...". ${telemetrySuffix}${repeatGuidance}`,
        };
    }

    if (shouldRequestCloudTTS()) {
        const cloudVoice = args.tts_voice || getStoredGoogleTtsVoice();
        const cloudSpeed =
            typeof args.tts_speed === 'number'
                ? args.tts_speed
                : typeof args.speed === 'number'
                  ? args.speed
                  : getStoredGoogleTtsSpeed();
        void cloudAudioPlayer
            .enqueueCloudSpeech(cleanMsg, {
                sessionId: args.session_id,
                voice: cloudVoice,
                speed: cloudSpeed,
            })
            .catch((err) => {
                console.error('[VoiceResponse] Vertex Cloud TTS stream error:', err);
            });
        return {
            ok: true,
            message: cleanMsg,
            engine: 'vertex-cloud-tts',
            summaryText: `OK: Streaming speech "${cleanMsg.slice(0, 40)}..." via Vertex Cloud TTS. ${telemetrySuffix}${repeatGuidance}`,
        };
    }

    const localVoice = args.tts_voice || getStoredLocalTtsVoice();
    void cloudAudioPlayer
        .enqueueLocalSpeech(cleanMsg, {
            sessionId: args.session_id,
            voice: localVoice,
        })
        .catch((err) => {
            console.warn('[VoiceResponse] Phonon 31M local streaming speech error:', err);
        });
    return {
        ok: true,
        message: cleanMsg,
        engine: 'phonon-31m-streaming',
        summaryText: `OK: Streaming on-device speech "${cleanMsg.slice(0, 40)}..." via Phonon 31M. ${telemetrySuffix}${repeatGuidance}`,
    };
}

export async function replayEchoSpeech(
    message: string,
    options: { speakerId?: number; speed?: number; onEnd?: () => void; onError?: (err: any) => void } = {}
): Promise<void> {
    const cleanMsg = (message || '').trim();
    if (!cleanMsg) {
        options.onEnd?.();
        return;
    }

    if (shouldRequestCloudTTS()) {
        cloudAudioPlayer.stopLocal();
        await cloudAudioPlayer.enqueueCloudSpeech(cleanMsg, {
            voice: getStoredGoogleTtsVoice(),
            speed: typeof options.speed === 'number' ? options.speed : getStoredGoogleTtsSpeed(),
            onEnd: options.onEnd,
            onError: options.onError,
        });
        return;
    }

    cloudAudioPlayer.stopLocal();
    await cloudAudioPlayer.enqueueLocalSpeech(cleanMsg, {
        voice: getStoredLocalTtsVoice(),
        onEnd: options.onEnd,
        onError: options.onError,
    });
}
