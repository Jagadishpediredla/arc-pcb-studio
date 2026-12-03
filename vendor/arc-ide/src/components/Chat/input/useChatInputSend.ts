import { useCallback } from 'react';
import { ContentBlock } from '../../../utils/tokenization';
import { visualContextService } from '../../../services/ai/VisualContextService';
import { clearDraft } from '../../../store/chatDraftStore';
import {
    MAX_BLOCK_CHARS,
    MAX_TERMINAL_BLOCK_CHARS,
    MAX_CHAT_MESSAGE_CHARS,
    truncateBlockContent,
} from './chatInputTypes';

interface UseChatInputSendProps {
    draftKey: string;
    segments: (string | ContentBlock)[];
    setSegments: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
    isLoading: boolean;
    isOffice: boolean;
    onSend: (message: string, blocks?: ContentBlock[]) => void;
    onAddToQueue: (text: string, blocks: ContentBlock[]) => void;
}

export function useChatInputSend({
    draftKey,
    segments,
    setSegments,
    isLoading,
    isOffice,
    onSend,
    onAddToQueue,
}: UseChatInputSendProps) {
    const triggerSend = useCallback((overrideSegments?: (string | ContentBlock)[]) => {
        const segs = overrideSegments ?? segments;
        const isCompletelyEmpty = segs.every(s => typeof s === 'string' ? s.trim() === '' : false);
        if (isCompletelyEmpty) return;
        if (isLoading) {
            handleQueueOrSend(overrideSegments);
            return;
        }

        let finalMessage = '';
        
        segs.forEach((seg, idx) => {
            if (typeof seg === 'string') {
                finalMessage += seg;
            } else {
                const block = seg;
                const typeStr = block.type;

                if ((typeStr as any) === 'command') {
                    finalMessage = block.content + ' ' + finalMessage;
                    return;
                }

                const meta = block.metadata || {};
                
                let markerHeader = '';
                const safeLabel = encodeURIComponent(block.label || '');
                const safePath = encodeURIComponent(meta.path || '');
                if (typeStr === 'code') {
                    const parts = [
                        'code',
                        meta.language || 'text',
                        safeLabel,
                        safePath,
                        meta.lineStart !== undefined ? String(meta.lineStart) : '',
                        meta.lineEnd !== undefined ? String(meta.lineEnd) : ''
                    ];
                    markerHeader = parts.join(':');
                } else if (typeStr === 'selection') {
                    const parts = [
                        'selection',
                        safeLabel,
                        meta.language || 'text',
                        safePath,
                        meta.lineStart !== undefined ? String(meta.lineStart) : '',
                        meta.lineEnd !== undefined ? String(meta.lineEnd) : ''
                    ];
                    markerHeader = parts.join(':');
                } else {
                    const parts = [
                        typeStr,
                        safeLabel,
                        safePath,
                        meta.lineStart !== undefined ? String(meta.lineStart) : '',
                        meta.lineEnd !== undefined ? String(meta.lineEnd) : '',
                        meta.language || ''
                    ];
                    markerHeader = parts.join(':');
                }

                const rawContent = block.content || '';
                const blockLimit = block.type === 'terminal-output' || block.type === 'terminal'
                    ? MAX_TERMINAL_BLOCK_CHARS
                    : MAX_BLOCK_CHARS;
                
                const safeContent = truncateBlockContent(
                    rawContent,
                    blockLimit,
                    block.label || block.type || 'block'
                );
                
                const cleanHeader = markerHeader.replace(/:+$/, '');
                if (finalMessage.length > 0 && !/\s$/.test(finalMessage)) {
                    finalMessage += ' ';
                }
                finalMessage += `<<BLOCK:${cleanHeader}>>\n${safeContent}\n<<END>>`;
                const nextSeg = segs[idx + 1];
                if (typeof nextSeg === 'string' && nextSeg.length > 0 && !/^\s/.test(nextSeg)) {
                    finalMessage += ' ';
                }
            }
        });

        if (finalMessage.length > MAX_CHAT_MESSAGE_CHARS) {
            finalMessage = truncateBlockContent(finalMessage, MAX_CHAT_MESSAGE_CHARS, 'message');
        }

        if (isOffice) {
            const visualCtx = visualContextService.harvest();
            if (visualCtx) {
                const harvestBlock = visualContextService.formatForPrompt(visualCtx);
                finalMessage = `<<BLOCK:System:Arc Office Environment>>\n${harvestBlock}\n<<END>>\n\n${finalMessage}`;
            }
        }

        const blocks: ContentBlock[] = segs.filter(seg => typeof seg !== 'string') as ContentBlock[];
        clearDraft(draftKey);
        setSegments(['']);
        onSend(finalMessage.trim(), blocks);

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('app-chat-scroll-to-bottom'));
        }

    }, [segments, isLoading, isOffice, onSend, draftKey, setSegments]);

    const handleQueueOrSend = useCallback((overrideSegments?: (string | ContentBlock)[]) => {
        const segs = overrideSegments ?? segments;
        if (isLoading) {
            const textSegments = segs.filter(s => typeof s === 'string') as string[];
            const blockSegments = segs.filter(s => typeof s !== 'string') as ContentBlock[];
            const fullText = textSegments.join(' ').trim();

            if (fullText !== '' || blockSegments.length > 0) {
                onAddToQueue(fullText, blockSegments);
                clearDraft(draftKey);
                setSegments(['']);
            }
        } else {
            triggerSend(overrideSegments);
        }
    }, [isLoading, segments, onAddToQueue, draftKey, setSegments, triggerSend]);

    return {
        triggerSend,
        handleQueueOrSend,
    };
}
