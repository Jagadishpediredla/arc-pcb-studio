import { useState, useRef, useEffect, useCallback, useDeferredValue } from 'react';
import { ContentBlock, normalizeChatSegments } from '../../../utils/tokenization';
import { getDraft, setDraft, clearDraft, flushDraft, getDraftKey, isDraftEmpty } from '../../../store/chatDraftStore';
import { summarizeContentForTag } from '../../../utils/tagSummarizer';

interface UseChatInputDraftProps {
    projectId: string | undefined;
    sessionId: string | undefined;
    sidebarId?: string;
    isActive?: boolean;
}

export function useChatInputDraft({
    projectId,
    sessionId,
    sidebarId,
    isActive = true,
}: UseChatInputDraftProps) {
    const draftKey = getDraftKey(projectId, sessionId, sidebarId);
    const instanceIdRef = useRef(`composer_${sidebarId || 'default'}_${Math.random().toString(36).slice(2, 8)}`);

    const [segments, setSegments] = useState<(string | ContentBlock)[]>(() => {
        const initial = getDraft(draftKey);
        const loaded = isDraftEmpty(initial) ? [''] : initial;
        return normalizeChatSegments(loaded);
    });

    const segmentsRef = useRef(segments);
    segmentsRef.current = segments;

    const inputRef = useRef<HTMLTextAreaElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const pendingFocusRef = useRef(false);
    const lastRenderedSegmentCountRef = useRef(0);

    const lastSegment = segments[segments.length - 1];
    const currentInput = typeof lastSegment === 'string' ? lastSegment : '';
    const currentInputRef = useRef(currentInput);
    const deferredSegments = segments;
    const deferredCurrentInput = currentInput;

    const prevDraftKeyRef = useRef(draftKey);
    useEffect(() => {
        if (prevDraftKeyRef.current !== draftKey) {
            if (!isDraftEmpty(segmentsRef.current)) {
                setDraft(prevDraftKeyRef.current, segmentsRef.current, instanceIdRef.current);
                flushDraft(prevDraftKeyRef.current);
            }
            prevDraftKeyRef.current = draftKey;

            const nextDraft = getDraft(draftKey);
            const loaded = isDraftEmpty(nextDraft) ? [''] : nextDraft;
            const normalized = normalizeChatSegments(loaded);
            setSegments(normalized);
            const lastStr = typeof loaded[loaded.length - 1] === 'string' ? (loaded[loaded.length - 1] as string) : '';
            currentInputRef.current = lastStr;
        }
    }, [draftKey]);

    // When this composer tab transitions to active, ensure latest draft from RAM is loaded
    const prevIsActiveRef = useRef(isActive);
    useEffect(() => {
        if (!prevIsActiveRef.current && isActive) {
            const currentMem = getDraft(draftKey);
            const targetDraft = isDraftEmpty(currentMem) ? [''] : currentMem;
            const normalized = normalizeChatSegments(targetDraft);
            if (JSON.stringify(normalized) !== JSON.stringify(segmentsRef.current)) {
                setSegments(normalized);
                const lastStr = typeof normalized[normalized.length - 1] === 'string'
                    ? (normalized[normalized.length - 1] as string)
                    : '';
                currentInputRef.current = lastStr;
            }
        }
        prevIsActiveRef.current = isActive;
    }, [isActive, draftKey]);

    // Only active composer writes drafts to storage while typing
    useEffect(() => {
        if (!isActive) return;
        if (isDraftEmpty(segments)) {
            clearDraft(draftKey, instanceIdRef.current);
        } else {
            setDraft(draftKey, segments, instanceIdRef.current);
        }
    }, [segments, draftKey, isActive]);

    useEffect(() => {
        const handleDraftSync = (e: any) => {
            // Ignore self-broadcast from the same composer instance
            if (e.detail?.senderId === instanceIdRef.current) return;

            // Never let background sync clobber the user's active composer while they are in it!
            if (isActive) return;

            if (e.detail?.key === draftKey && Array.isArray(e.detail?.segments)) {
                const incoming = e.detail.segments;
                if (JSON.stringify(incoming) !== JSON.stringify(segmentsRef.current)) {
                    const normalized = normalizeChatSegments(incoming);
                    setSegments(normalized);
                    const lastStr = typeof normalized[normalized.length - 1] === 'string'
                        ? (normalized[normalized.length - 1] as string)
                        : '';
                    currentInputRef.current = lastStr;
                }
            }
        };
        window.addEventListener('arc-draft-sync', handleDraftSync);
        return () => window.removeEventListener('arc-draft-sync', handleDraftSync);
    }, [draftKey, isActive]);

    useEffect(() => {
        return () => {
            if (!isDraftEmpty(segmentsRef.current)) {
                flushDraft(draftKey);
            }
        };
    }, [draftKey]);

    useEffect(() => {
        currentInputRef.current = currentInput;
    }, [currentInput]);

    const updateLastSegment = useCallback((text: string) => {
        if (text.includes('<<BLOCK:')) {
            setSegments(prev => {
                const head = prev.slice(0, -1);
                return normalizeChatSegments([...head, text]);
            });
            return;
        }
        setSegments(prev => {
            const newSegs = [...prev];
            if (newSegs.length === 0) return [text];
            if (typeof newSegs[newSegs.length - 1] === 'string') {
                newSegs[newSegs.length - 1] = text;
            } else {
                newSegs.push(text);
            }
            return newSegs;
        });
    }, []);

    const appendContextBlock = useCallback((rawBlock: ContentBlock) => {
        const block: ContentBlock = {
            ...rawBlock,
            content: (rawBlock.type === 'text' || rawBlock.metadata?.source === 'clipboard')
                ? rawBlock.content
                : summarizeContentForTag(rawBlock.content, rawBlock.type, rawBlock.label, rawBlock.metadata),
            metadata: {
                ...(rawBlock.metadata || {}),
                fullContent: rawBlock.metadata?.fullContent || rawBlock.content,
            }
        };
        setSegments(prev => {
            const exists = prev.some(seg => 
                typeof seg !== 'string' && 
                seg.label === block.label && 
                seg.content === block.content
            );
            if (exists) return prev;

            const newSegs = [...prev];
            // If the only segment was an empty string, clear it so the chip is cleanly at start
            if (newSegs.length === 1 && typeof newSegs[0] === 'string' && newSegs[0].trim() === '') {
                newSegs.length = 0;
            } else if (newSegs.length > 0 && typeof newSegs[newSegs.length - 1] === 'string') {
                const lastStr = (newSegs[newSegs.length - 1] as string);
                if (!lastStr.endsWith(' ') && lastStr.length > 0) {
                    newSegs[newSegs.length - 1] = lastStr + ' ';
                }
            }
            newSegs.push(block);
            newSegs.push(' ');
            pendingFocusRef.current = true;
            return newSegs;
        });
    }, []);

    const removeBlock = useCallback((indexToRemove: number) => {
        setSegments(prev => {
            const newSegs = prev.filter((_, i) => i !== indexToRemove);
            const merged: (string | ContentBlock)[] = [];
            let currentStr = '';
            
            for (const seg of newSegs) {
                if (typeof seg === 'string') {
                    currentStr += seg;
                } else {
                    if (currentStr) {
                        merged.push(currentStr);
                        currentStr = '';
                    }
                    merged.push(seg);
                }
            }
            merged.push(currentStr);
            return merged;
        });
        requestAnimationFrame(() => {
            if (inputRef.current) {
                inputRef.current.focus();
            }
        });
    }, []);

    return {
        draftKey,
        segments,
        setSegments,
        segmentsRef,
        inputRef,
        containerRef,
        pendingFocusRef,
        lastRenderedSegmentCountRef,
        currentInput,
        currentInputRef,
        deferredSegments,
        deferredCurrentInput,
        updateLastSegment,
        appendContextBlock,
        removeBlock,
    };
}
