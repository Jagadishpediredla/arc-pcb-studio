import { useCallback, useEffect, useRef } from 'react';
import { ChatMessage, ChatAttachment } from '../../../types';
import { ContentBlock } from '../../../utils/tokenization';
import { healingRegistry } from '../../../utils/generativeUiHealing';
import { arcToast } from '../../../utils/toast';
import { getCompatStorage } from '../../../utils/arcStorage';
import { createMessageId } from '../utils/cloudMessageAdapters';
import { getNextMessageSequence, ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { gitService } from '../../../services/gitService';
import { AIEvents } from '../../../services/aiEventBus';
import { ingestYouTubeContext } from '../../../services/youtubeContextService';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { formatQueuedFollowUpContext, QueuedSendOptions } from '../../../services/agents/core/midTurnContextFormatter';

export interface UseChatSendHandlerOptions {
    isLoading: boolean;
    autoHealCountRef: React.MutableRefObject<number>;
    user: any;
    setLoginModalOpen: (open: boolean) => void;
    ensureActiveSessionId: (name: string) => Promise<string>;
    projectPath?: string;
    isSpecialist?: boolean;
    history: ChatMessage[];
    onUpdateHistory: (msgs: ChatMessage[]) => void;
    persistDisplayedHistory: (messages: ChatMessage[], sessionId: string, options?: { syncCloud?: boolean }) => Promise<void>;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    sidebarId?: string;
    setReasoningText: React.Dispatch<React.SetStateAction<string>>;
    setCloudRunStatus: React.Dispatch<React.SetStateAction<string>>;
    processTurn: (
        currentHistory: ChatMessage[],
        prompt: string,
        userMessageId?: string,
        overrideSessionId?: string,
        extraBlocks?: ContentBlock[],
        attachments?: ChatAttachment[],
        preTurnCommitId?: string,
        turnStartTime?: number,
        extraSystemContext?: string
    ) => Promise<void>;
    handleSendRef: React.MutableRefObject<any>;
}

export interface UseChatSendHandlerReturn {
    handleSend: (text: string, blocks?: ContentBlock[], options?: QueuedSendOptions) => Promise<void>;
}

export function useChatSendHandler({
    isLoading,
    autoHealCountRef,
    user,
    setLoginModalOpen,
    ensureActiveSessionId,
    projectPath,
    isSpecialist,
    history,
    onUpdateHistory,
    persistDisplayedHistory,
    setIsLoading,
    sidebarId,
    setReasoningText,
    setCloudRunStatus,
    processTurn,
    handleSendRef,
}: UseChatSendHandlerOptions): UseChatSendHandlerReturn {

    const isSubmittingRef = useRef(false);

    const handleSend = useCallback(async (text: string, blocks?: ContentBlock[], options?: QueuedSendOptions) => {
        const textToSend = text.trim();

        if ((!textToSend && (!blocks || blocks.length === 0)) || isLoading || isSubmittingRef.current) return;
        isSubmittingRef.current = true;
        try {

        if (!textToSend.startsWith('[UI Render Auto-Heal') && !textToSend.startsWith('[UI Render Fix')) {
            autoHealCountRef.current = 0;
            healingRegistry.clearAll();
        }

        if (!user) {
            setLoginModalOpen(true);
            arcToast.info('Please sign in with your Google account to chat with Arc AI.');
            return;
        }

        const effectiveSessionId = await ensureActiveSessionId(textToSend.slice(0, 60) || 'New Chat');
        if (effectiveSessionId && chatSessionCache.isSessionRunning(effectiveSessionId)) {
            console.warn('[Chat] Ignoring overlapping handleSend while session is still running:', effectiveSessionId);
            return;
        }

        let preTurnCommitId: string | undefined = undefined;
        const resolvedProjectPath = isSpecialist ? '' : (projectPath || getCompatStorage('projectPath') || '');
        const turnStartTime = performance.now();
        const messageId = createMessageId('user');
        console.log(`[Latency] [${messageId}] 🚀 T0: User clicked Send (${new Date().toLocaleTimeString()}.${Date.now() % 1000})`);

        if (resolvedProjectPath) {
            try {
                preTurnCommitId = (await gitService.createPreTurnCheckpoint(resolvedProjectPath, textToSend)) || undefined;
                console.log(`[Latency] [${messageId}] ⏱️ T1: Pre-turn Git checkpoint: +${Math.round(performance.now() - turnStartTime)}ms`);
            } catch (err) {
                console.warn('[Git VCS] Failed to capture pre-turn checkpoint:', err);
            }
        }

        // Automatic YouTube Ingestion on Send
        const youtubeBlocks = (blocks || []).filter(
            b => b.type === 'youtube' || (b.type as string) === 'youtube' || b.metadata?.source === 'youtube' ||
            (typeof b.content === 'string' && (b.content.includes('youtube.com') || b.content.includes('youtu.be')))
        );

        if (youtubeBlocks.length > 0) {
            for (const yt of youtubeBlocks) {
                const ytUrl = yt.metadata?.url || yt.content;
                if (ytUrl && !yt.metadata?.ingested) {
                    try {
                        arcToast.info('Ingesting YouTube video transcript & knowledge...');
                        const res = await ingestYouTubeContext({
                            url: ytUrl,
                            projectPath: resolvedProjectPath || undefined,
                            sidebarId,
                            onProgress: (status) => console.log(`[YouTube Ingestion] ${status}`),
                            ensureSessionForContext: async () => effectiveSessionId,
                            showToast: (msg, type) => {
                                if (type === 'error') arcToast.error(msg);
                                else arcToast.success(msg);
                            }
                        });
                        yt.metadata = {
                            ...yt.metadata,
                            ingested: true,
                            artifactPath: res?.artifactPath,
                            artifactName: res?.artifactName,
                            source: 'youtube-memx',
                        };
                    } catch (ytErr) {
                        console.warn('[YouTube Ingestion] Notice:', ytErr);
                    }
                }
            }
        }

        const userMsg: ChatMessage = {
            id: messageId,
            role: 'user',
            text: textToSend,
            timestamp: Date.now(),
            sequence: getNextMessageSequence(history),
            commitId: preTurnCommitId,
            attachments: blocks?.filter(b => b.type === 'image' || b.type === 'file' || (b.type as string) === 'video' || b.type === 'youtube' || b.type === 'link').map(b => ({
                id: createMessageId('attach'),
                type: (b.type === 'youtube' ? 'file' : ((b.type as string) === 'video' ? 'video' : (b.type === 'image' ? 'image' : 'file'))) as any,
                name: b.label || b.metadata?.fileName || (b.type === 'youtube' ? 'YouTube Transcript' : (b.type === 'link' ? 'Web Link' : 'Attachment')),
                path: b.metadata?.artifactPath || b.metadata?.path || (typeof b.content === 'string' && (b.content.includes('/') || b.content.includes('\\')) ? b.content : undefined),
                content: b.content,
                mimeType: b.type === 'youtube' ? 'text/markdown' : b.metadata?.mimeType,
                metadata: {
                    ...b.metadata,
                    source: b.type === 'youtube' ? 'youtube-memx' : (b.type === 'link' ? 'web' : b.metadata?.source),
                    url: b.type === 'youtube' || b.type === 'link' ? b.content : undefined
                }
            })) || [],
            blocks: blocks ? [...blocks] : undefined
        };

        const newUserHistory = ensureSequentialHistory([...history, userMsg]);
        onUpdateHistory(newUserHistory);
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('app-chat-scroll-to-bottom'));
        }

        await persistDisplayedHistory(newUserHistory, effectiveSessionId, { syncCloud: false });

        setIsLoading(true);
        if (sidebarId) AIEvents.agentGeneratingStart(sidebarId);
        setReasoningText('');
        setCloudRunStatus('waiting_for_llm');

        const queuedContext = options?.fromQueue
            ? formatQueuedFollowUpContext(options.remainingQueueCount)
            : undefined;
        await processTurn(newUserHistory, textToSend, messageId, effectiveSessionId, blocks, userMsg.attachments, preTurnCommitId, turnStartTime, queuedContext);
        } finally {
            isSubmittingRef.current = false;
        }
    }, [
        isLoading,
        autoHealCountRef,
        user,
        setLoginModalOpen,
        ensureActiveSessionId,
        projectPath,
        history,
        onUpdateHistory,
        persistDisplayedHistory,
        setIsLoading,
        sidebarId,
        setReasoningText,
        setCloudRunStatus,
        processTurn,
    ]);

    useEffect(() => {
        handleSendRef.current = handleSend;
    }, [handleSend, handleSendRef]);

    return { handleSend };
}
