import { useState, useEffect } from 'react';
import { copyToClipboard } from '../../../utils/clipboard';

export interface ChatSelectionState {
    x: number;
    y: number;
    text: string;
}

export function useChatSelection(messageId: string, role: string, sidebarId?: string) {
    const [selection, setSelection] = useState<ChatSelectionState | null>(null);

    const handleMouseUp = (e: React.MouseEvent) => {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 0) {
            const range = sel.getRangeAt(0);
            const rect = range.getBoundingClientRect();
            setSelection({
                x: rect.left + rect.width / 2,
                y: rect.top,
                text: sel.toString().trim(),
            });
        }
    };

    const handleAskArc = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (selection) {
            window.dispatchEvent(new CustomEvent('mention-to-ai', {
                detail: { 
                    type: 'selection', 
                    content: selection.text,
                    label: 'Quote from Chat',
                    source: 'chat',
                    target: sidebarId,
                    metadata: {
                        messageId,
                        role,
                    },
                },
            }));
            setSelection(null);
            window.getSelection()?.removeAllRanges();
        }
    };

    const handleCopySelection = async (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (selection) {
            try {
                await copyToClipboard(selection.text);
            } catch (err) {}
            setSelection(null);
            window.getSelection()?.removeAllRanges();
        }
    };

    useEffect(() => {
        if (!selection) return;
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (!target.closest('[data-ask-arc-popup]')) {
                setSelection(null);
                window.getSelection()?.removeAllRanges();
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [selection]);

    return {
        selection,
        handleMouseUp,
        handleAskArc,
        handleCopySelection,
    };
}
