import React, { useEffect, useMemo, useRef } from 'react';
import { ContentBlock } from '../../../utils/tokenization';
import { isPlaceholderString } from '../../../store/chatDraftStore';
import {
    escapeHtml,
    extractTextFromNodes,
    isImageBlock,
    renderTokenHtml,
} from './chatInputTokens';

interface UseChatInputEditorSyncParams {
    segments: (string | ContentBlock)[];
    setSegments: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
    handleInputChange: (e: React.ChangeEvent<any>) => void;
    removeBlock: (index: number) => void;
    isLoading: boolean;
    isDictating: boolean;
    stopAndGetFinalText?: () => Promise<string>;
    onAddToQueue: (text: string, blocks?: ContentBlock[]) => void;
    triggerSend: (overrideSegments?: (string | ContentBlock)[]) => void;
    isActive?: boolean;
}

export function useChatInputEditorSync({
    segments,
    setSegments,
    handleInputChange,
    removeBlock,
    isLoading,
    isDictating,
    stopAndGetFinalText,
    onAddToQueue,
    triggerSend,
    isActive = true,
}: UseChatInputEditorSyncParams) {
    const editorRef = useRef<HTMLDivElement>(null);
    const isInternalTypingRef = useRef(false);
    const prevBlockSignatureRef = useRef<string>('');
    const isSubmittingRef = useRef(false);
    const latestTextRef = useRef<string>('');
    const inputDebounceTimerRef = useRef<any>(null);

    const flushInputSync = () => {
        if (inputDebounceTimerRef.current) {
            clearTimeout(inputDebounceTimerRef.current);
            inputDebounceTimerRef.current = null;
        }
        const text = latestTextRef.current;
        handleInputChange({ target: { value: text, selectionStart: text.length } } as any);
    };

    const undoStackRef = useRef<(string | ContentBlock)[][]>([]);
    const redoStackRef = useRef<(string | ContentBlock)[][]>([]);
    const lastHistorySnapshotRef = useRef<string>('');
    const historyTimerRef = useRef<any>(null);

    const pushHistory = (newSegs: (string | ContentBlock)[]) => {
        const json = JSON.stringify(newSegs);
        if (json === lastHistorySnapshotRef.current) return;
        if (lastHistorySnapshotRef.current) {
            undoStackRef.current.push(JSON.parse(lastHistorySnapshotRef.current));
            if (undoStackRef.current.length > 50) {
                undoStackRef.current.shift();
            }
        }
        lastHistorySnapshotRef.current = json;
        redoStackRef.current = [];
    };

    const handleUndo = () => {
        if (undoStackRef.current.length === 0) return;
        const previous = undoStackRef.current.pop()!;
        redoStackRef.current.push(JSON.parse(JSON.stringify(segments)));
        lastHistorySnapshotRef.current = JSON.stringify(previous);
        isInternalTypingRef.current = false;
        setSegments(previous);
    };

    const handleRedo = () => {
        if (redoStackRef.current.length === 0) return;
        const next = redoStackRef.current.pop()!;
        undoStackRef.current.push(JSON.parse(JSON.stringify(segments)));
        lastHistorySnapshotRef.current = JSON.stringify(next);
        isInternalTypingRef.current = false;
        setSegments(next);
    };

    useEffect(() => {
        if (!lastHistorySnapshotRef.current) {
            lastHistorySnapshotRef.current = JSON.stringify(segments);
        }
        return () => {
            if (inputDebounceTimerRef.current) {
                clearTimeout(inputDebounceTimerRef.current);
            }
            if (historyTimerRef.current) {
                clearTimeout(historyTimerRef.current);
            }
        };
    }, []);

    const imageBlocks = useMemo(() => {
        const list: { block: ContentBlock; index: number }[] = [];
        segments.forEach((seg, idx) => {
            if (typeof seg !== 'string' && isImageBlock(seg)) {
                list.push({ block: seg, index: idx });
            }
        });
        return list;
    }, [segments]);

    const nonImageSegments = useMemo(
        () => segments.filter((seg) => typeof seg === 'string' || !isImageBlock(seg)),
        [segments]
    );

    const sanitizedSegments = useMemo(
        () =>
            nonImageSegments.map((seg) => {
                if (typeof seg === 'string') {
                    return seg
                        .replace(/[\uFFFC\uE000-\uF8FF\u200B-\u200D\uFEFF]/g, '')
                        .replace(/^[\r\n]+/, '');
                }
                return seg;
            }),
        [nonImageSegments]
    );

    const isSingleEmptyText = useMemo(
        () =>
            sanitizedSegments.length === 0 ||
            sanitizedSegments.every((seg) => {
                if (typeof seg !== 'string') return false;
                return isPlaceholderString(seg) || seg.trim() === '';
            }),
        [sanitizedSegments]
    );

    useEffect(() => {
        const currentBlockSignature = sanitizedSegments
            .map((s) => (typeof s === 'string' ? '' : `${s.type}:${s.label}:${s.content?.slice(0, 30)}`))
            .join('|');
        const blocksChanged = currentBlockSignature !== prevBlockSignatureRef.current;
        prevBlockSignatureRef.current = currentBlockSignature;

        const el = editorRef.current;
        if (!el) {
            isInternalTypingRef.current = false;
            return;
        }

        // During active dictation, do not let external React re-renders disturb the live interim text or trailing caret
        if (isDictating) {
            return;
        }

        // 1. If internal typing just occurred and token blocks didn't change, DOM text is already accurate
        if (isInternalTypingRef.current && !blocksChanged) {
            isInternalTypingRef.current = false;
            return;
        }
        isInternalTypingRef.current = false;

        // 2. If token blocks didn't change and extracted DOM text already matches segment text, do not overwrite DOM
        const segmentsText = sanitizedSegments
            .filter((s) => typeof s === 'string')
            .join('');
        const currentDomText = extractTextFromNodes(Array.from(el.childNodes));

        if (!blocksChanged && currentDomText === segmentsText) {
            return;
        }

        const isTrulyEmpty = sanitizedSegments.length === 0 ||
            (sanitizedSegments.length === 1 && typeof sanitizedSegments[0] === 'string' && sanitizedSegments[0] === '');

        if (isTrulyEmpty) {
            if (el.innerHTML !== '') {
                el.innerHTML = '';
            }
            return;
        }

        let html = '';
        sanitizedSegments.forEach((seg, i) => {
            html += typeof seg === 'string' ? escapeHtml(seg) : renderTokenHtml(seg, i);
        });

        // If html ends with a token block, append an editable space so the caret can rest after it
        if (html.endsWith('</span>')) {
            html += '&nbsp;';
        }

        if (el.innerHTML !== html) {
            el.innerHTML = html;
        }

        // STRICT CARET SAFETY: Never remove selection or move caret if this editor is inactive
        // or if it doesn't currently hold active document focus!
        if (isActive && document.activeElement === el) {
            try {
                const range = document.createRange();
                const sel = window.getSelection();
                range.selectNodeContents(el);
                range.collapse(false);
                sel?.removeAllRanges();
                sel?.addRange(range);
            } catch {
                // Ignore selection range failures on detached DOM nodes
            }
        }
    }, [sanitizedSegments, isActive]);

    const handleInput = (e: React.FormEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        isInternalTypingRef.current = true;
        const text = extractTextFromNodes(Array.from(el.childNodes));
        latestTextRef.current = text;

        // Instantly toggle placeholder in DOM without triggering React render (0ms latency)
        const placeholder = el.parentElement?.querySelector('[data-placeholder="true"]') as HTMLElement | null;
        if (placeholder) {
            const hasTokens = segments.some((s) => typeof s !== 'string');
            placeholder.style.display = (text.trim() === '' && !hasTokens) ? '' : 'none';
        }

        if (inputDebounceTimerRef.current) {
            clearTimeout(inputDebounceTimerRef.current);
        }

        // Fast path: if user typed '/' or '@' or cleared text, trigger menu quickly (50ms);
        // otherwise debounce React state updates by 350ms so typing & backspacing is 100% fluid like VS Code!
        const needsImmediate = text.endsWith('/') || text.endsWith('@') || text.endsWith(' ') || text === '';
        const delay = needsImmediate ? 50 : 350;

        inputDebounceTimerRef.current = setTimeout(() => {
            inputDebounceTimerRef.current = null;
            handleInputChange({ target: { value: text, selectionStart: text.length } } as any);
        }, delay);

        if (historyTimerRef.current) clearTimeout(historyTimerRef.current);
        historyTimerRef.current = setTimeout(() => {
            pushHistory(segments);
        }, 1000);
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const removeBtn = (e.target as HTMLElement).closest('[data-remove-token]');
        if (!removeBtn) return;
        e.preventDefault();
        e.stopPropagation();
        const idxStr = removeBtn.getAttribute('data-remove-token');
        if (idxStr !== null) {
            const idx = parseInt(idxStr, 10);
            if (!isNaN(idx)) {
                pushHistory(segments);
                removeBlock(idx);
            }
        }
    };

    const handleSendOrQueueAction = async () => {
        flushInputSync();
        if (isSubmittingRef.current) return;
        isSubmittingRef.current = true;
        try {
            let finalText = '';
            if (isDictating && stopAndGetFinalText) {
                finalText = await stopAndGetFinalText();
            }

            const currentEl = editorRef.current;
            const domText = currentEl ? extractTextFromNodes(Array.from(currentEl.childNodes)).trim() : '';
            const textSegments = segments.filter((s) => typeof s === 'string') as string[];
            const blockSegments = segments.filter((s) => typeof s !== 'string') as ContentBlock[];
            const fullText = (finalText || domText || textSegments.join(' ')).trim();

            if (isLoading) {
                if (fullText !== '' || blockSegments.length > 0) {
                    onAddToQueue(fullText, blockSegments);
                    setSegments(['']);
                    if (currentEl) currentEl.innerHTML = '';
                }
                return;
            }

            if (fullText !== '' || blockSegments.length > 0) {
                const outgoingSegments: (string | ContentBlock)[] =
                    blockSegments.length > 0
                        ? fullText
                            ? [...blockSegments, fullText]
                            : blockSegments
                        : [fullText];
                setSegments(['']);
                if (currentEl) currentEl.innerHTML = '';
                triggerSend(outgoingSegments);
            }
        } finally {
            isSubmittingRef.current = false;
        }
    };

    return {
        editorRef,
        imageBlocks,
        sanitizedSegments,
        isSingleEmptyText,
        pushHistory,
        handleUndo,
        handleRedo,
        handleInput,
        handleClick,
        handleSendOrQueueAction,
    };
}
