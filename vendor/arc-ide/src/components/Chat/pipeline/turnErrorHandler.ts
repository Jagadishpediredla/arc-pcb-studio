import { ChatMessage } from '../../../types';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { ensureSequentialHistory, getNextMessageSequence, hasVisibleContent } from '../../../utils/chatHistoryUtils';
import { createMessageId } from '../utils/cloudMessageAdapters';
import { soundService } from '../../../services/soundService';
import { serverConfig } from '../../../services/serverConfig';

export interface HandleTurnErrorOptions {
    error: any;
    isTimeout: boolean;
    isStopping: boolean;
    effectiveTurnSessionId: string;
    streamingMsgIdRef: React.MutableRefObject<string | null>;
    turnStreamBuffer: any;
    streamedText: string;
    finalizeLocalHistory: (
        currentHistory: ChatMessage[],
        streamingMsgId: string,
        finalText: string,
        streamResult?: any,
        isError?: boolean,
        errorText?: string,
        isStopped?: boolean
    ) => ChatMessage[];
    updateTurnSessionHistory: (updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
    persistDisplayedHistory: (
        messages: ChatMessage[],
        sessionId: string,
        options?: { syncCloud?: boolean; isFinal?: boolean }
    ) => Promise<void>;
    isDataCore: boolean;
    setLoginModalOpen: (open: boolean) => void;
}

export function extractConcreteProviderError(rawError: any): { code?: number; detail: string; isUserAuthError: boolean } {
    const rawMsg = (rawError?.message ? String(rawError.message) : String(rawError || 'Connection failed unexpectedly.'))
        .replace(/^Request failed:\s*/i, '')
        .replace(/\bADK\b/g, 'Arc Server')
        .replace(/\bArcCloud Inference error\b/gi, 'Arc Server')
        .trim();

    const codeMatch = rawError?.status || rawMsg.match(/\((\d{3})\)|status\s+(\d{3})|\bHTTP\s+(\d{3})\b/i);
    const code = typeof rawError?.status === 'number'
        ? rawError.status
        : codeMatch
            ? Number(codeMatch[1] || codeMatch[2] || codeMatch[3])
            : undefined;

    // Extract readable JSON error.message if upstream returned a raw JSON blob inside the error string
    let readable = rawMsg;
    const jsonStart = rawMsg.indexOf('{');
    if (jsonStart !== -1) {
        const jsonCandidate = rawMsg.slice(jsonStart);
        try {
            const parsed = JSON.parse(jsonCandidate);
            const innerMsg = parsed?.error?.message || parsed?.message || parsed?.detail;
            if (typeof innerMsg === 'string' && innerMsg.trim()) {
                const prefix = rawMsg.slice(0, jsonStart).trim().replace(/[:\s]+$/, '');
                readable = prefix ? `${prefix}: ${innerMsg.trim()}` : innerMsg.trim();
            }
        } catch {
            // Keep raw message if trailing payload isn't standalone JSON
        }
    }

    const lower = rawMsg.toLowerCase();
    const isUserAuthError =
        lower.includes('please sign in') ||
        lower.includes('arc account') ||
        lower.includes('firebase id token') ||
        (code === 401 && !lower.includes('api key') && !lower.includes('river') && !lower.includes('openrouter') && !lower.includes('tokenharbor') && !lower.includes('gemini'));

    return { code, detail: readable, isUserAuthError };
}

export async function handleTurnError({
    error,
    isTimeout,
    isStopping,
    effectiveTurnSessionId,
    streamingMsgIdRef,
    turnStreamBuffer,
    streamedText,
    finalizeLocalHistory,
    updateTurnSessionHistory,
    persistDisplayedHistory,
    isDataCore,
    setLoginModalOpen,
}: HandleTurnErrorOptions): Promise<void> {
    const wasUserStop = (isStopping || error?.name === 'AbortError' || error?.message?.includes('aborted')) && !isTimeout;
    const wasStopped = wasUserStop;
    let failedHistory: ChatMessage[] = [];
    const activeTurnMsgId = chatSessionCache.getStreamingMsgId(effectiveTurnSessionId) || streamingMsgIdRef.current;
    const hadStreamingMsg = !!activeTurnMsgId;

    let errorMsg: string;
    if (isTimeout) {
        errorMsg = 'Arc Server (504): Connection timed out (180s).';
    } else if (error?.message?.includes('Failed to fetch') || error?.name === 'TypeError') {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            errorMsg = 'Arc Server: Network disconnected. Please check your internet connection.';
        } else {
            errorMsg = `Arc Server: Connection failed — server (${serverConfig.getActiveBaseUrl()}) is unreachable or closed the connection.`;
        }
    } else {
        const { code, detail, isUserAuthError } = extractConcreteProviderError(error);
        if (isUserAuthError) {
            errorMsg = /^Arc Server\b/i.test(detail) ? detail : `Arc Server (${code || 401}): Authentication required. Please sign in to continue.`;
            setLoginModalOpen(true);
        } else if (/^Arc Server\b/i.test(detail)) {
            errorMsg = detail;
        } else {
            errorMsg = `${code ? `Arc Server (${code})` : 'Arc Server'}: ${detail || 'Request failed unexpectedly.'}`;
        }
    }

    if (activeTurnMsgId) {
        const msgId = activeTurnMsgId;

        turnStreamBuffer.flush();
        const finalText = turnStreamBuffer.getCombinedText() || streamedText;

        updateTurnSessionHistory((prev: ChatMessage[]) => {
            failedHistory = finalizeLocalHistory(
                prev,
                msgId,
                finalText,
                undefined,
                !wasStopped,
                wasStopped ? undefined : errorMsg,
                wasStopped
            );

            const msg = failedHistory.find(m => m.id === msgId);
            if (msg && !hasVisibleContent(msg)) {
                failedHistory = failedHistory.filter(m => m.id !== msgId);
            }

            return failedHistory;
        });

        chatSessionCache.setStreamingMsgId(effectiveTurnSessionId, null);
        if (streamingMsgIdRef.current === msgId) streamingMsgIdRef.current = null;
    }

    if (!wasStopped) {
        console.error('[Chat] processTurn failed:', errorMsg, error);
        soundService.playAgentError?.();

        if (!hadStreamingMsg) {
            updateTurnSessionHistory((prev: ChatMessage[]) => {
                const lastUserText = [...prev].reverse().find(m => m.role === 'user')?.text || '';
                failedHistory = ensureSequentialHistory([...prev, {
                    id: createMessageId('error'),
                    role: 'model',
                    isError: true,
                    errorMessage: errorMsg,
                    text: errorMsg,
                    retryText: lastUserText,
                    timestamp: Date.now(),
                    sequence: getNextMessageSequence(prev)
                } as ChatMessage]);
                return failedHistory;
            });
        }
    }

    chatSessionCache.setStreamingMsgId(effectiveTurnSessionId, null);
    if (effectiveTurnSessionId && failedHistory.length > 0) {
        await persistDisplayedHistory(failedHistory, effectiveTurnSessionId, { syncCloud: !isDataCore, isFinal: true });
    }
}
