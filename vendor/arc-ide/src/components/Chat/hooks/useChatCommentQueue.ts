import { useState, useRef, useCallback, useEffect } from 'react';
import { ContentBlock } from '../../../utils/tokenization';
import { ChatMessage } from '../../../types';
import { adkClient } from '../../../services/adk/adkClient';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { arcToast } from '../../../utils/toast';
import { createMessageId, serializeQueuedInstruction } from '../utils/cloudMessageAdapters';
import { formatMidTurnUserMessage, QueuedSendOptions } from '../../../services/agents/core/midTurnContextFormatter';

export interface QueuedCommentItem {
    id: string;
    text: string;
    blocks?: ContentBlock[];
}

export interface UseChatCommentQueueProps {
    isLoading: boolean;
    activeSessionId?: string;
    onUpdateHistory: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
    streamingMsgIdRef: React.MutableRefObject<string | null>;
    handleSendRef: React.MutableRefObject<((text: string, blocks?: ContentBlock[], options?: QueuedSendOptions) => Promise<void> | void) | null>;
    showToast: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export function useChatCommentQueue({
    isLoading,
    activeSessionId,
    onUpdateHistory,
    streamingMsgIdRef,
    handleSendRef,
    showToast,
}: UseChatCommentQueueProps) {
    const [queuedComments, setQueuedComments] = useState<QueuedCommentItem[]>([]);
    const pendingCommentsRef = useRef<QueuedCommentItem[]>([]);
    const remoteMidTurnCountBySessionRef = useRef<Map<string, number>>(new Map());

    const formatRemoteMidTurnPayload = useCallback((sessionKey: string, instruction: string): string => {
        const key = sessionKey || 'arc-default';
        const nextCount = (remoteMidTurnCountBySessionRef.current.get(key) || 0) + 1;
        remoteMidTurnCountBySessionRef.current.set(key, nextCount);
        return formatMidTurnUserMessage(instruction, {
            includeFullProtocol: nextCount === 1,
            commentIndex: nextCount,
        });
    }, []);

    const [queueMode, setQueueMode] = useState<'queue' | 'immediate'>(() => {
        return (localStorage.getItem('arc_agent_queue_mode') as 'queue' | 'immediate') || 'queue';
    });

    useEffect(() => {
        const handleModeChange = (e: any) => {
            if (e.detail?.mode) setQueueMode(e.detail.mode);
        };
        window.addEventListener('arc-agent-queue-mode-change', handleModeChange);
        return () => window.removeEventListener('arc-agent-queue-mode-change', handleModeChange);
    }, []);

    const handleReorderComments = useCallback((newOrder: QueuedCommentItem[]) => {
        setQueuedComments(newOrder);
        pendingCommentsRef.current = [...newOrder];
    }, []);

    const handleDeleteComment = useCallback((id: string) => {
        setQueuedComments(prev => prev.filter(c => c.id !== id));
        pendingCommentsRef.current = pendingCommentsRef.current.filter(c => c.id !== id);
    }, []);

    const handleEditComment = useCallback((id: string, newText: string) => {
        setQueuedComments(prev => prev.map(c => c.id === id ? { ...c, text: newText } : c));
        pendingCommentsRef.current = pendingCommentsRef.current.map(c => c.id === id ? { ...c, text: newText } : c);
    }, []);

    const handleAddToQueue = useCallback(async (
        text: string,
        blocks?: ContentBlock[],
        options?: { forceImmediate?: boolean }
    ) => {
        if (!isLoading) return;

        const textToInject = text.trim();
        if (!textToInject && (!blocks || blocks.length === 0)) return;

        // Voice input & explicit steering bypass the queue setting and always inject immediately
        const shouldInjectImmediate = options?.forceImmediate !== undefined ? options.forceImmediate : queueMode === 'immediate';

        if (!shouldInjectImmediate) {
            const comment = { id: createMessageId('comment'), text: textToInject, blocks };
            setQueuedComments(prev => [...prev, comment]);
            pendingCommentsRef.current.push(comment);
            // Message added to queue (toast removed)
            return;
        }

        // Direct mid-flight injection into active agent loop
        const serializedInstruction = serializeQueuedInstruction(textToInject, blocks);
        if (!serializedInstruction) return;

        try {
            let injected = false;
            try {
                const { adaptiveSteeringManager } = await import('../../../services/agents/core/AdaptiveSteeringManager');
                const targetNs = activeSessionId || 'arc-default';
                adaptiveSteeringManager.injectGuidance(targetNs, serializedInstruction);
                if (streamingMsgIdRef.current || (activeSessionId && chatSessionCache.isSessionRunning(activeSessionId))) {
                    injected = true;
                }
            } catch {}
            if (!injected) {
                const remotePayload = formatRemoteMidTurnPayload(activeSessionId || '', serializedInstruction);
                injected = await adkClient.injectMessage(activeSessionId || '', remotePayload);
            }

            if (!injected) {
                const comment = { id: createMessageId('comment'), text: textToInject, blocks };
                setQueuedComments(prev => [...prev, comment]);
                pendingCommentsRef.current.push(comment);
                // Instruction queued (toast removed)
                return;
            }

            if (streamingMsgIdRef.current) {
                const interruptContent = textToInject || (blocks?.length ? `Injected ${blocks.length} context block(s)` : 'Injected intermediate instruction');
                onUpdateHistory(prev => prev.map(msg => {
                    if (msg.id !== streamingMsgIdRef.current) return msg;
                    const existingParts = msg.parts || [];
                    const nextOrder = existingParts.length > 0
                        ? Math.max(...existingParts.map(part => part.order)) + 1
                        : 0;
                    return {
                        ...msg,
                        parts: [...existingParts, { id: createMessageId('interrupt'), type: 'interrupt', content: interruptContent, order: nextOrder, timestamp: Date.now() }],
                    };
                }));
            }

            // Comment injected (toast removed)
        } catch (err) {
            console.error('Failed to inject message:', err);
            const comment = { id: createMessageId('comment'), text: textToInject, blocks };
            setQueuedComments(prev => [...prev, comment]);
            pendingCommentsRef.current.push(comment);
            // Instruction queued (toast removed)
        }
    }, [isLoading, queueMode, activeSessionId, onUpdateHistory, streamingMsgIdRef, showToast, formatRemoteMidTurnPayload]);

    const handleSendImmediateComment = useCallback(async (id: string) => {
        const comment = queuedComments.find(c => c.id === id);
        if (!comment) return;
        handleDeleteComment(id);
        if (!isLoading) {
            handleSendRef.current?.(comment.text, comment.blocks, {
                fromQueue: true,
                remainingQueueCount: pendingCommentsRef.current.length,
            });
            return;
        }
        const serializedInstruction = serializeQueuedInstruction(comment.text, comment.blocks);
        if (!serializedInstruction) return;

        try {
            let injectedLocal = false;
            try {
                const { adaptiveSteeringManager } = await import('../../../services/agents/core/AdaptiveSteeringManager');
                const targetNs = activeSessionId || 'arc-default';
                adaptiveSteeringManager.injectGuidance(targetNs, serializedInstruction);
                injectedLocal = Boolean(streamingMsgIdRef.current || (activeSessionId && chatSessionCache.isSessionRunning(activeSessionId)));
            } catch {}
            if (!injectedLocal) {
                const remotePayload = formatRemoteMidTurnPayload(activeSessionId || '', serializedInstruction);
                await adkClient.injectMessage(activeSessionId || '', remotePayload);
            }

            if (streamingMsgIdRef.current) {
                const interruptContent = comment.text?.trim() || (comment.blocks?.length ? `Injected ${comment.blocks.length} context block(s)` : 'Injected intermediate instruction');
                onUpdateHistory(prev => prev.map(msg => {
                    if (msg.id !== streamingMsgIdRef.current) return msg;
                    const existingParts = msg.parts || [];
                    const nextOrder = existingParts.length > 0
                        ? Math.max(...existingParts.map(part => part.order)) + 1
                        : 0;
                    return {
                        ...msg,
                        parts: [...existingParts, { id: createMessageId('interrupt'), type: 'interrupt', content: interruptContent, order: nextOrder, timestamp: Date.now() }],
                    };
                }));
            }

            showToast('Message injected into agent loop', 'success');
        } catch (err) {
            console.error('Failed to inject message:', err);
            showToast('Failed to inject message', 'error');
        }
    }, [queuedComments, isLoading, activeSessionId, onUpdateHistory, streamingMsgIdRef, handleSendRef, handleDeleteComment, showToast, formatRemoteMidTurnPayload]);

    const popNextQueuedComment = useCallback((): QueuedCommentItem | null => {
        if (pendingCommentsRef.current.length === 0) return null;
        const next = pendingCommentsRef.current[0];
        setQueuedComments(prev => prev.slice(1));
        pendingCommentsRef.current = pendingCommentsRef.current.slice(1);
        return next;
    }, []);

    return {
        queuedComments,
        pendingCommentsRef,
        queueMode,
        setQueueMode,
        handleReorderComments,
        handleDeleteComment,
        handleEditComment,
        handleAddToQueue,
        handleSendImmediateComment,
        popNextQueuedComment,
    };
}
