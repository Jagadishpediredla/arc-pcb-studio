import React, { useState, useRef, useEffect } from 'react';
import { ChatMessage } from '../../../types';
import { parseMarkers, ContentBlock } from '../../../utils/tokenization';
import { MermaidDiagram } from '../../Markdown/MermaidDiagram';
import { InputToken, resolveImageBlockSrc, resolveLocalSrc } from '../InputToken';
import { MarkdownImageLightbox } from '../../Editor/markdown/MarkdownImageLightbox';
import { copyToClipboard } from '../../../utils/clipboard';
import { parseIntercomCaller } from './chatIntercomParser';

const isImageBlock = (block: any): boolean => {
    if (!block) return false;
    if (block.type === 'image') return true;
    if (block.metadata?.mimeType?.startsWith('image/')) return true;
    const name = (block.metadata?.path || block.metadata?.fileName || block.label || '').toLowerCase();
    return /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(name);
};

export interface ChatUserMessageProps {
    message: ChatMessage;
    isLast?: boolean;
    formattedUserTime?: string;
    onRestore?: (messageId: string, commitId?: string) => void;
    onRetry?: () => void;
    onTagBlock?: (type: string, content: string, title?: string) => void;
    onSelectBlock?: (block: ContentBlock, index: number) => void;
    sidebarId?: string;
}

export const ChatUserMessage: React.FC<ChatUserMessageProps> = React.memo(({
    message,
    isLast,
    formattedUserTime,
    onRestore,
    onRetry,
    onTagBlock,
    onSelectBlock,
    sidebarId,
}) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const [userCopied, setUserCopied] = useState(false);
    const [isTruncated, setIsTruncated] = useState(false);
    const [lightboxImage, setLightboxImage] = useState<{ src: string; label: string } | null>(null);
    const messageContentRef = useRef<HTMLDivElement>(null);

    const intercom = React.useMemo(() => {
        return parseIntercomCaller(message.text, sidebarId);
    }, [message.text, sidebarId]);

    const activeText = intercom ? intercom.cleanText : (message.text || '');

    // Extract images from message.attachments and markers
    const attachedImages = React.useMemo(() => {
        const list: Array<{ block: ContentBlock; src: string; label: string }> = [];
        const seen = new Set<string>();

        if (Array.isArray(message.attachments)) {
            for (const att of message.attachments) {
                if (att && isImageBlock(att)) {
                    const isTruncated = typeof att.content === 'string' && att.content.includes('[image truncated');
                    const rawSrc = att.path || (isTruncated ? '' : att.content);
                    const src = resolveLocalSrc(rawSrc);
                    if (src && !seen.has(src)) {
                        seen.add(src);
                        list.push({
                            block: {
                                type: 'image' as any,
                                content: att.path || att.content,
                                label: att.name || 'Image',
                                metadata: { path: att.path, mimeType: att.mimeType, fileName: att.name }
                            },
                            src,
                            label: att.name || 'Image'
                        });
                    }
                }
            }
        }

        const segments = parseMarkers(activeText);
        for (const seg of segments) {
            if (typeof seg !== 'string' && isImageBlock(seg)) {
                const src = resolveImageBlockSrc(seg);
                if (src && !seen.has(src)) {
                    seen.add(src);
                    list.push({
                        block: seg,
                        src,
                        label: seg.label || seg.metadata?.fileName || 'Image'
                    });
                }
            }
        }

        return list;
    }, [message.attachments, activeText]);

    const MAX_COLLAPSED_HEIGHT = 600;

    useEffect(() => {
        if (!messageContentRef.current) return;
        const text = activeText;
        const lineCount = text.split('\n').length;
        // Never truncate standard user messages; only truncate massive pasted logs/dumps
        if (text.length < 1500 && lineCount < 25) {
            setIsTruncated(false);
            return;
        }

        const checkTruncation = () => {
            if (!messageContentRef.current) return;
            const sh = messageContentRef.current.scrollHeight;
            if (sh > MAX_COLLAPSED_HEIGHT + 60) {
                setIsTruncated(true);
            } else {
                setIsTruncated(false);
            }
        };

        checkTruncation();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(checkTruncation) : null;
        if (ro && messageContentRef.current) {
            ro.observe(messageContentRef.current);
        }
        return () => ro?.disconnect();
    }, [activeText]);

    const handleCopyUserText = async () => {
        if (!activeText) return;
        try {
            await copyToClipboard(activeText);
            setUserCopied(true);
            setTimeout(() => setUserCopied(false), 2000);
        } catch {}
    };

    if (!message.text) return null;

    return (
        <div className="w-full flex flex-col items-end group/user-turn">
            <div
                className="relative transition-colors duration-300 overflow-visible outline-none ml-auto max-w-[85%] min-w-[80px] w-fit z-[5] shadow-card border-0 !rounded-2xl px-4 py-2.5 bg-card select-text cursor-text"
                style={{ background: 'var(--gradient-card)' }}
            >
                <div className="relative group/user-msg">
                    {/* Attached Images Visual Gallery */}
                    {attachedImages.length > 0 && (
                        <div className="flex flex-wrap gap-2 mb-2 select-none">
                            {attachedImages.map((img, idx) => (
                                <div
                                    key={idx}
                                    onClick={() => setLightboxImage({ src: img.src, label: img.label })}
                                    className="relative group/img rounded-xl overflow-hidden bg-panel shadow-card cursor-pointer transition-all duration-200 hover:opacity-95 hover:scale-[1.02] border-0 w-20 h-20 max-w-[80px] max-h-[80px] shrink-0"
                                >
                                    <img
                                        src={img.src}
                                        alt={img.label}
                                        className="w-full h-full object-cover rounded-xl"
                                        onError={(e) => {
                                            (e.currentTarget as HTMLImageElement).style.opacity = '0.3';
                                        }}
                                    />
                                    <div className="absolute inset-0 bg-black/35 opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center">
                                        <span className="material-symbols-outlined text-white text-[18px] drop-shadow-md">zoom_in</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Inter-Agent Caller / Communication Intent Header */}
                    {intercom && (
                        <div className="flex items-center gap-1.5 mb-2.5 pb-2 border-b border-border-dim select-none flex-wrap">
                            {/* Caller */}
                            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-panel text-text-primary text-[11px] font-medium shadow-card">
                                <span className={`material-symbols-outlined text-[14px] ${intercom.callerColor}`}>
                                    {intercom.callerIcon}
                                </span>
                                <span className="tracking-tight">{intercom.callerLabel}</span>
                            </div>

                            {/* Direction Arrow */}
                            <span className="material-symbols-outlined text-[13px] text-icon-muted shrink-0 mx-0.5">
                                arrow_forward
                            </span>

                            {/* Target Sub-Agent */}
                            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-panel text-text-primary text-[11px] font-medium shadow-card">
                                <span className={`material-symbols-outlined text-[14px] ${intercom.targetColor}`}>
                                    {intercom.targetIcon}
                                </span>
                                <span className="tracking-tight">{intercom.targetLabel}</span>
                            </div>

                            {/* Intent Badge */}
                            {intercom.intent && (
                                <div className="ml-auto inline-flex items-center px-2 py-0.5 rounded-md bg-elevated text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                                    {intercom.intent}
                                </div>
                            )}
                        </div>
                    )}

                    <div 
                        ref={messageContentRef}
                        className={`text-[13px] font-sans font-normal text-text-primary leading-[1.6] whitespace-pre-wrap break-words min-w-0 transition-colors duration-300 ${!isExpanded && isTruncated ? 'max-h-[600px] overflow-hidden' : ''}`}
                    >
                        {parseMarkers(activeText).map((seg, i, arr) => {
                            if (typeof seg !== 'string' && isImageBlock(seg) && attachedImages.length > 0) {
                                return null;
                            }
                            if (typeof seg === 'string') {
                                const needsLeadingSpace = i > 0 && typeof arr[i - 1] !== 'string' && !seg.startsWith(' ');
                                return (
                                    <span key={i} className="inline">
                                        {needsLeadingSpace ? ' ' : ''}{seg}
                                    </span>
                                );
                            }
                            
                            // 1. Inline Mermaid Diagram for User Messages
                            const code = seg.content || '';
                            const isMermaid = seg.type === 'code' && (
                                seg.metadata?.language === 'mermaid' || 
                                /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|pie|gantt|erDiagram|journey|c4Context|mindmap|timeline)/i.test(code.trim())
                            );

                            if (isMermaid) {
                                return (
                                    <div key={i} className="my-4 w-full overflow-hidden">
                                        <MermaidDiagram 
                                            chart={code} 
                                            className="!bg-panel !border-0 !shadow-none !mb-0 rounded-xl" 
                                            onTag={() => onTagBlock?.('text', code, 'Mermaid Diagram')}
                                        />
                                    </div>
                                );
                            }

                            return (
                                <InputToken 
                                    key={i} 
                                    block={seg} 
                                    isSmall={true}
                                    variant="inline"
                                />
                            );
                        })}

                        {/* Subtle Bottom Fade only when truncated */}
                        {!isExpanded && isTruncated && (
                            <div className="absolute bottom-0 left-0 right-0 h-4 bg-gradient-to-t from-card to-transparent pointer-events-none rounded-b-2xl" />
                        )}
                    </div>
                    
                    {isTruncated && (
                        <div className="mt-2 flex items-center justify-start">
                            <button
                                onClick={() => setIsExpanded(!isExpanded)}
                                className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-bg-hover hover:bg-bg-active text-text-secondary hover:text-text-primary text-[11px] font-medium transition-colors border-0 cursor-pointer shadow-card"
                            >
                                <span className="material-symbols-outlined text-[14px]">
                                    {isExpanded ? 'expand_less' : 'expand_more'}
                                </span>
                                <span>{isExpanded ? 'Show less' : 'Show more'}</span>
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* User Action Bar — Below the Bubble, Right-Aligned */}
            {!message.isStreaming && (
                <div className={`mt-1 flex items-center justify-end gap-1.5 pr-1 select-none transition-opacity duration-150 ${
                    isLast ? 'opacity-90 pointer-events-auto' : 'opacity-0 group-hover/user-turn:opacity-100 group-hover:opacity-100 pointer-events-none group-hover/user-turn:pointer-events-auto group-hover:pointer-events-auto'
                }`}>
                    {/* Timestamp */}
                    {formattedUserTime && (
                        <span className="text-[11px] font-sans text-text-tertiary font-normal select-none mr-0.5 whitespace-nowrap">
                            {formattedUserTime}
                        </span>
                    )}

                    {/* Resend Prompt — only shown if user request is lingering without an AI reply */}
                    {isLast && onRetry && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onRetry();
                            }}
                            className="p-1 rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer border-none bg-transparent outline-none"
                            data-tooltip="Resend"
                            aria-label="Resend"
                        >
                            <span className="material-symbols-outlined text-[14px]">refresh</span>
                        </button>
                    )}

                    {/* Copy Button */}
                    <button
                        onClick={handleCopyUserText}
                        className="p-1 rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer border-none bg-transparent outline-none"
                        data-tooltip={userCopied ? 'Copied' : 'Copy'}
                        aria-label="Copy message"
                    >
                        <span className="material-symbols-outlined text-[14px]">
                            {userCopied ? 'check' : 'content_copy'}
                        </span>
                    </button>

                    {/* Revert / Rollback Button */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (onRestore) {
                                onRestore(message.id, message.commitId);
                            } else {
                                window.dispatchEvent(new CustomEvent('app-action-rollback', {
                                    detail: { messageId: message.id, commitId: message.commitId }
                                }));
                            }
                        }}
                        className="p-1 rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer border-none bg-transparent outline-none"
                        data-tooltip={message.commitId ? `Rollback to this turn (${message.commitId.substring(0, 7)})` : 'Rollback to this turn'}
                        aria-label="Rollback"
                    >
                        <span className="material-symbols-outlined text-[14px]">undo</span>
                    </button>
                </div>
            )}

            {/* Image Fullscreen Preview Lightbox */}
            {lightboxImage && (
                <MarkdownImageLightbox
                    src={lightboxImage.src}
                    alt={lightboxImage.label}
                    onClose={() => setLightboxImage(null)}
                />
            )}
        </div>
    );
});
