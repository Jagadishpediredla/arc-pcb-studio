/**
 * useChatVoiceBridge.ts
 *
 * Bridges Echo Live Voice Overlay events (`arc-voice-submit-prompt`,
 * `arc-voice-stop-agent`, `arc-echo-agent-closed`) cleanly to the active chat
 * send/steering/stop pipeline without mutating visible user message text.
 */

import { useEffect, useRef } from 'react';
import { ContentBlock } from '../../../utils/tokenization';
import {
    cloudAudioPlayer,
    isEchoAgentActive,
    isEchoMicMuted,
    markEchoClosedPendingNotice,
    setEchoAgentActive,
    whistleService,
} from '../../../services/voice';

const claimedVoiceTurnIds = new Set<string>();

export function claimVoiceTurnId(turnId?: string): boolean {
    if (!turnId) return true;
    if (claimedVoiceTurnIds.has(turnId)) return false;
    claimedVoiceTurnIds.add(turnId);
    if (claimedVoiceTurnIds.size > 100) {
        const oldest = claimedVoiceTurnIds.values().next().value;
        if (oldest) claimedVoiceTurnIds.delete(oldest);
    }
    return true;
}

interface UseChatVoiceBridgeOptions {
    isActive?: boolean;
    isLoading: boolean;
    onSend: (text: string, blocks?: ContentBlock[]) => void;
    onStop?: () => void;
    onAddToQueue?: (
        text: string,
        blocks?: ContentBlock[],
        options?: { forceImmediate?: boolean }
    ) => void;
    onSendImmediateComment?: (commentText: string) => void;
}

export function useChatVoiceBridge({
    isActive = true,
    isLoading,
    onSend,
    onStop,
    onAddToQueue,
    onSendImmediateComment,
}: UseChatVoiceBridgeOptions): void {
    const isLoadingRef = useRef(isLoading);
    const onSendRef = useRef(onSend);
    const onStopRef = useRef(onStop);
    const onAddToQueueRef = useRef(onAddToQueue);
    const onImmediateCommentRef = useRef(onSendImmediateComment);

    isLoadingRef.current = isLoading;
    onSendRef.current = onSend;
    onStopRef.current = onStop;
    onAddToQueueRef.current = onAddToQueue;
    onImmediateCommentRef.current = onSendImmediateComment;

    useEffect(() => {
        if (!isActive) return;

        const handleVoiceSubmit = (e: Event) => {
            if (!isEchoAgentActive() || isEchoMicMuted()) {
                return;
            }
            const detail = (e as CustomEvent).detail || {};
            const cleanText = typeof detail.text === 'string' ? detail.text.trim() : '';
            if (!cleanText) return;
            if (!claimVoiceTurnId(typeof detail.turnId === 'string' ? detail.turnId : undefined)) return;

            if (isLoadingRef.current) {
                const steeringPrompt =
                    `[USER VOICE STEERING WHILE WORKING]: ${cleanText}\n` +
                    `Update your tracked task plan with this message, adapt immediately, and only call voice_response ONCE at the end with 1 ultra-short sentence (5-15 words).`;

                if (onAddToQueueRef.current) {
                    onAddToQueueRef.current(steeringPrompt, [], { forceImmediate: true });
                } else if (onImmediateCommentRef.current) {
                    onImmediateCommentRef.current(cleanText);
                } else {
                    onSendRef.current(cleanText, []);
                }
            } else {
                onSendRef.current(cleanText, []);
            }
        };

        const handleVoiceStop = () => {
            try {
                cloudAudioPlayer.stopAndCancelAll();
                whistleService.cancelRecording();
            } catch {}
            if (isLoadingRef.current) {
                onStopRef.current?.();
            }
        };

        const handleEchoClosed = () => {
            setEchoAgentActive(false);
            markEchoClosedPendingNotice();
            try {
                cloudAudioPlayer.stopAndCancelAll();
                whistleService.cancelRecording();
            } catch {}
        };

        window.addEventListener('arc-voice-submit-prompt', handleVoiceSubmit);
        window.addEventListener('arc-voice-stop-agent', handleVoiceStop);
        window.addEventListener('arc-echo-agent-closed', handleEchoClosed);

        return () => {
            window.removeEventListener('arc-voice-submit-prompt', handleVoiceSubmit);
            window.removeEventListener('arc-voice-stop-agent', handleVoiceStop);
            window.removeEventListener('arc-echo-agent-closed', handleEchoClosed);
        };
    }, [isActive]);
}
