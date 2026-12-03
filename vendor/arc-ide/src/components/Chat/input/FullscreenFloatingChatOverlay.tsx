/**
 * FullscreenFloatingChatOverlay.tsx
 *
 * Floating bottom-center composer rendered over any fullscreen Command Panel
 * pane when enabled in Appearance settings. Displays a compact 2-line agent
 * progress bar, an optional expandable scrollable thread history card, the
 * exact ChatInputArea composer, and a sleek restore pill when minimized.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChatMessage } from '../../../types';
import { StreamBuffer } from '../../../hooks/useTokenBuffer';
import { deriveFullscreenAgentProgress } from './fullscreenAgentProgress';
import {
    getFullscreenChatExpanded,
    getFullscreenChatMinimized,
    setFullscreenChatExpanded,
    setFullscreenChatMinimized,
    subscribeFullscreenChatPrefs,
} from '../../../services/fullscreenChatPrefs';
import { setFloatingChatLayoutMetrics } from '../../../services/floatingChatPositionTracker';
import { useFullscreenTileFooterOffset } from '../../../services/fullscreenTileFooterOffset';
import { useActiveTheme } from '../../../hooks/useActiveTheme';

const EMPTY_STREAM_PARTS: Array<{ type: string; content: string }> = [];

export interface FullscreenFloatingChatOverlayProps {
    isVisible: boolean;
    isLoading: boolean;
    cloudRunStatus?: string;
    displayStatus?: string;
    reasoningText?: string;
    history: ChatMessage[];
    streamBuffer?: StreamBuffer;
    streamingMsgId?: string | null;
    queuedCount?: number;
    agentLabel?: string;
    renderExpandedThread?: (endRef: React.RefObject<HTMLDivElement | null>) => React.ReactNode;
    children: React.ReactNode;
}

export const FullscreenFloatingChatOverlay: React.FC<FullscreenFloatingChatOverlayProps> = ({
    isVisible,
    isLoading,
    cloudRunStatus,
    displayStatus,
    reasoningText,
    history,
    streamBuffer,
    queuedCount = 0,
    agentLabel = 'Arc Agent',
    renderExpandedThread,
    children,
}) => {
    const [isMinimized, setIsMinimized] = useState<boolean>(() => getFullscreenChatMinimized());
    const [isExpanded, setIsExpanded] = useState<boolean>(() => getFullscreenChatExpanded());
    const [isComposerOpen, setIsComposerOpen] = useState<boolean>(() => getFullscreenChatExpanded());
    const [isScrolledUp, setIsScrolledUp] = useState<boolean>(false);
    const footerOffsetPx = useFullscreenTileFooterOffset(isVisible && !isMinimized);
    const { isLight } = useActiveTheme();

    const threadScrollRef = useRef<HTMLDivElement | null>(null);
    const threadEndRef = useRef<HTMLDivElement | null>(null);
    const cardContainerRef = useRef<HTMLDivElement | null>(null);
    const pinnedToBottomRef = useRef<boolean>(true);

    useEffect(() => {
        const expanded = getFullscreenChatExpanded();
        setIsMinimized(getFullscreenChatMinimized());
        setIsExpanded(expanded);
        setIsComposerOpen(expanded);
    }, [isVisible]);

    useEffect(() => {
        return subscribeFullscreenChatPrefs(() => {
            const expanded = getFullscreenChatExpanded();
            setIsMinimized(getFullscreenChatMinimized());
            setIsExpanded(expanded);
            if (expanded) setIsComposerOpen(true);
        });
    }, []);

    // Automatically restore and open floating composer when a mention or chat-open event occurs in fullscreen
    useEffect(() => {
        const handleMentionOrOpen = () => {
            if (getFullscreenChatMinimized()) {
                setFullscreenChatMinimized(false);
                setIsMinimized(false);
            }
            setIsComposerOpen(true);
        };
        window.addEventListener('mention-to-ai', handleMentionOrOpen, true);
        window.addEventListener('arc-open-chat', handleMentionOrOpen, true);
        return () => {
            window.removeEventListener('mention-to-ai', handleMentionOrOpen, true);
            window.removeEventListener('arc-open-chat', handleMentionOrOpen, true);
        };
    }, []);

    // Real-time measurement of the chat overlay card height to broadcast to WorkspaceBottomDock
    useLayoutEffect(() => {
        if (!isVisible || isMinimized) {
            setFloatingChatLayoutMetrics({ isVisible: false, height: 0 });
            return;
        }

        const measure = () => {
            if (!cardContainerRef.current) return;
            const rect = cardContainerRef.current.getBoundingClientRect();
            setFloatingChatLayoutMetrics({
                isVisible: true,
                height: Math.round(rect.height),
            });
        };

        measure();

        if (typeof ResizeObserver !== 'undefined' && cardContainerRef.current) {
            const ro = new ResizeObserver(measure);
            ro.observe(cardContainerRef.current);
            return () => {
                ro.disconnect();
                setFloatingChatLayoutMetrics({ isVisible: false, height: 0 });
            };
        }

        return () => {
            setFloatingChatLayoutMetrics({ isVisible: false, height: 0 });
        };
    }, [isVisible, isMinimized, isExpanded, isComposerOpen]);

    const streamedParts = useSyncExternalStore(
        (callback) => {
            if (!isVisible || !isLoading || !streamBuffer) return () => {};
            return streamBuffer.subscribe(() => callback());
        },
        () => (isVisible && isLoading && streamBuffer ? streamBuffer.getSnapshot() : EMPTY_STREAM_PARTS),
        () => EMPTY_STREAM_PARTS
    );

    const progress = useMemo(
        () =>
            deriveFullscreenAgentProgress({
                isLoading,
                cloudRunStatus,
                displayStatus,
                reasoningText,
                history,
                streamedParts,
                queuedCount,
                agentLabel,
            }),
        [isLoading, cloudRunStatus, displayStatus, reasoningText, history, streamedParts, queuedCount, agentLabel]
    );

    useEffect(() => {
        if (!isVisible || isMinimized || !isExpanded) return;
        if (!pinnedToBottomRef.current) return;
        const el = threadScrollRef.current;
        if (el) {
            el.scrollTop = el.scrollHeight;
        }
    }, [isVisible, isMinimized, isExpanded, history, streamedParts, isLoading]);

    const canExpand = Boolean(renderExpandedThread);
    const showExpandedCard = canExpand && isExpanded;
    const isFullComposerVisible = isComposerOpen || showExpandedCard;

    // Click outside or press Escape to collapse expanded composer back to sleek compact pill
    useEffect(() => {
        if (!isFullComposerVisible) return;

        const handlePointerDown = (event: PointerEvent | MouseEvent) => {
            const target = event.target as Node | null;
            if (!target) return;

            if (cardContainerRef.current?.contains(target)) {
                return;
            }

            if (
                document.querySelector('[data-radix-popper-content-wrapper]')?.contains(target) ||
                document.querySelector('[role="menu"]')?.contains(target) ||
                document.querySelector('[role="listbox"]')?.contains(target) ||
                document.querySelector('.arc-modal')?.contains(target)
            ) {
                return;
            }

            setIsExpanded(false);
            setFullscreenChatExpanded(false);
            setIsComposerOpen(false);
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                const hasOpenPopover = Boolean(
                    document.querySelector('[data-radix-popper-content-wrapper]')
                );
                if (hasOpenPopover) return;
                if (showExpandedCard) {
                    setIsExpanded(false);
                    setFullscreenChatExpanded(false);
                } else {
                    setIsComposerOpen(false);
                }
            }
        };

        window.addEventListener('pointerdown', handlePointerDown, true);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('pointerdown', handlePointerDown, true);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [isFullComposerVisible, showExpandedCard]);

    if (!isVisible || typeof document === 'undefined') {
        return null;
    }

    const focusComposerInput = () => {
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                const input = cardContainerRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea');
                input?.focus();
            });
        });
    };

    const handleOpenComposer = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsComposerOpen(true);
        focusComposerInput();
    };

    const handleOpenVoiceFromPill = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsComposerOpen(true);
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                const voiceBtn = cardContainerRef.current?.querySelector<HTMLButtonElement>('#chat-voice-button');
                if (voiceBtn) {
                    voiceBtn.click();
                } else {
                    focusComposerInput();
                }
            });
        });
    };

    const handleCollapseToPill = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsExpanded(false);
        setFullscreenChatExpanded(false);
        setIsComposerOpen(false);
    };

    const handleMinimize = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsExpanded(false);
        setFullscreenChatExpanded(false);
        setIsComposerOpen(false);
        setIsMinimized(true);
        setFullscreenChatMinimized(true);
        setFloatingChatLayoutMetrics({ isVisible: false, height: 0 });
    };

    const handleToggleExpand = (e: React.MouseEvent) => {
        e.stopPropagation();
        const next = !isExpanded;
        setIsExpanded(next);
        setFullscreenChatExpanded(next);
        if (next) setIsComposerOpen(true);
    };

    // Unified single-button size toggle: expand thread from composer, or collapse thread back to compact bar
    const handleToggleSizeMode = (e: React.MouseEvent) => {
        if (showExpandedCard || !canExpand) {
            handleCollapseToPill(e);
            return;
        }
        e.stopPropagation();
        setIsExpanded(true);
        setFullscreenChatExpanded(true);
        setIsComposerOpen(true);
    };

    const handleThreadScroll = () => {
        const el = threadScrollRef.current;
        if (!el) return;
        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        const nearBottom = distanceFromBottom <= 56;
        pinnedToBottomRef.current = nearBottom;
        setIsScrolledUp(!nearBottom);
    };

    const scrollToBottom = (e: React.MouseEvent) => {
        e.stopPropagation();
        pinnedToBottomRef.current = true;
        setIsScrolledUp(false);
        const el = threadScrollRef.current;
        if (el) {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        }
    };

    const overlayStateAttr = showExpandedCard ? 'card-expanded' : isFullComposerVisible ? 'expanded' : 'compact-pill';

    return createPortal(
        <div
            ref={cardContainerRef}
            data-fullscreen-chat-overlay={overlayStateAttr}
            data-floating-chat-overlay="true"
            data-floating-chat-minimized={isMinimized ? 'true' : 'false'}
            data-footer-offset-px={footerOffsetPx}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            className={`fixed bottom-5 z-[100020] pointer-events-auto will-change-transform transition-[width,transform,opacity] duration-200 ease-out ${
                isMinimized ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
            style={{
                left: '50%',
                transform: isMinimized
                    ? 'translate3d(-50%, 16px, 0) scale(0.95)'
                    : `translate3d(-50%, ${-footerOffsetPx}px, 0)`,
                width: isFullComposerVisible ? 'min(760px, calc(100vw - 32px))' : 'min(360px, calc(100vw - 32px))',
                maxWidth: isFullComposerVisible ? '760px' : '360px',
                visibility: isMinimized ? 'hidden' : 'visible',
            }}
        >
            {/* Compact Pill Launcher (Default Idle State in Fullscreen) */}
            {!isFullComposerVisible && (
                <div
                    role="button"
                    tabIndex={0}
                    data-fullscreen-chat-pill="true"
                    onClick={handleOpenComposer}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setIsComposerOpen(true);
                            focusComposerInput();
                        }
                    }}
                    aria-label="Open command and chat box"
                    className="group/pill flex items-center justify-between gap-3 h-12 pl-5 pr-2.5 rounded-full bg-elevated hover:bg-elevated-hover transition-colors duration-150 cursor-text select-none outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                    style={{
                        border: isLight ? '1px solid rgba(15, 23, 42, 0.16)' : '1px solid rgba(255, 255, 255, 0.14)',
                        boxShadow: isLight
                            ? '0 0 22px 3px rgba(15, 23, 42, 0.14), 0 16px 38px 2px rgba(15, 23, 42, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.85)'
                            : '0 0 0 1px rgba(0, 0, 0, 0.85), 0 0 26px 6px rgba(0, 0, 0, 0.82), 0 16px 40px 4px rgba(0, 0, 0, 0.92), inset 0 1px 0 rgba(255, 255, 255, 0.09)',
                    }}
                >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {progress.isActive && (
                            <span className="material-symbols-outlined text-[15px] text-blue-400 animate-spin shrink-0">
                                progress_activity
                            </span>
                        )}
                        <span className="text-[14.5px] font-normal tracking-[0.01em] text-text-secondary group-hover/pill:text-text-primary transition-colors truncate">
                            {progress.isActive ? progress.line1 : 'Command or Ask'}
                        </span>
                    </div>

                    <button
                        type="button"
                        onClick={handleOpenVoiceFromPill}
                        title="Voice input"
                        aria-label="Voice input"
                        className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-transparent hover:bg-card-hover text-text-secondary hover:text-text-primary transition-colors border-0 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[19px]">mic</span>
                    </button>
                </div>
            )}

            {/* Expanded Full Chat Input Box (kept mounted while collapsed so mentions & drafts persist) */}
            <div
                className={isFullComposerVisible ? 'rounded-2xl bg-elevated overflow-visible flex flex-col' : 'hidden'}
                style={
                    isFullComposerVisible
                        ? {
                              border: isLight
                                  ? '1px solid rgba(15, 23, 42, 0.16)'
                                  : '1px solid rgba(255, 255, 255, 0.14)',
                              boxShadow: isLight
                                  ? '0 0 28px 4px rgba(15, 23, 42, 0.16), 0 22px 54px 4px rgba(15, 23, 42, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.85)'
                                  : '0 0 0 1px rgba(0, 0, 0, 0.9), 0 0 34px 10px rgba(0, 0, 0, 0.84), 0 24px 60px 6px rgba(0, 0, 0, 0.95), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
                          }
                        : undefined
                }
            >
                {/* Compact 1-Line Agent Progress Header */}
                <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-elevated rounded-t-2xl select-none shrink-0 border-0">
                    <button
                        type="button"
                        onClick={canExpand ? handleToggleExpand : undefined}
                        disabled={!canExpand}
                        title={canExpand ? (showExpandedCard ? 'Collapse chat thread' : 'Expand chat thread') : undefined}
                        aria-label={canExpand ? (showExpandedCard ? 'Collapse chat thread' : 'Expand chat thread') : undefined}
                        aria-expanded={showExpandedCard}
                        className={`flex items-center gap-2 min-w-0 flex-1 text-left bg-transparent border-0 p-0 outline-none select-none transition-colors ${
                            canExpand ? 'cursor-pointer group/progress' : 'cursor-default'
                        }`}
                    >
                        <div className="shrink-0 flex items-center justify-center">
                            {progress.isActive ? (
                                <span className="material-symbols-outlined text-[13px] text-blue-400 animate-spin block">
                                    progress_activity
                                </span>
                            ) : (
                                <span
                                    className={`inline-block w-1.5 h-1.5 rounded-full ${
                                        progress.hasError ? 'bg-red-500' : 'bg-emerald-400'
                                    }`}
                                />
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 min-w-0 flex-1 leading-none select-none pointer-events-none">
                            <span className="text-[11.5px] font-semibold text-text-primary group-hover/progress:text-text-primary shrink-0">
                                {progress.line1}
                            </span>
                            {progress.line2 && (
                                <span className="text-[11px] font-normal text-text-secondary group-hover/progress:text-text-primary truncate">
                                    · {progress.line2}
                                </span>
                            )}
                        </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={handleToggleSizeMode}
                            title={
                                showExpandedCard || !canExpand
                                    ? 'Collapse to compact bar'
                                    : 'Expand chat thread'
                            }
                            aria-label={
                                showExpandedCard || !canExpand
                                    ? 'Collapse to compact bar'
                                    : 'Expand chat thread'
                            }
                            aria-expanded={showExpandedCard}
                            className={`shrink-0 whitespace-nowrap w-7 h-7 rounded-lg flex items-center justify-center transition-colors border-0 cursor-pointer ${
                                showExpandedCard
                                    ? 'bg-primary hover:bg-primary-hover text-on-primary'
                                    : 'bg-card hover:bg-card-hover text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[16px]">
                                {showExpandedCard || !canExpand ? 'close_fullscreen' : 'open_in_full'}
                            </span>
                        </button>

                        <button
                            type="button"
                            onClick={handleMinimize}
                            title="Minimize chat to header"
                            aria-label="Minimize chat input to header"
                            className="shrink-0 whitespace-nowrap w-7 h-7 rounded-lg bg-card hover:bg-card-hover text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-[17px]">
                                remove
                            </span>
                        </button>
                    </div>
                </div>

                {/* Expandable Scrollable Chat Interface Card */}
                {showExpandedCard && (
                    <div
                        className="relative bg-panel shrink-0"
                        style={{
                            borderTop: isLight ? '1px solid rgba(15, 23, 42, 0.08)' : '1px solid rgba(255, 255, 255, 0.07)',
                            borderBottom: isLight ? '1px solid rgba(15, 23, 42, 0.08)' : '1px solid rgba(255, 255, 255, 0.07)',
                        }}
                    >
                        <div
                            ref={threadScrollRef}
                            onScroll={handleThreadScroll}
                            onWheel={(e) => e.stopPropagation()}
                            className="flex flex-col overflow-y-auto overflow-x-hidden custom-scrollbar px-4 pt-3 pb-2 text-text-primary chat-scroll-container border-0"
                            style={{
                                height: 'min(54vh, 480px)',
                                maxHeight: `calc(100vh - ${220 + footerOffsetPx}px)`,
                            }}
                        >
                            {renderExpandedThread?.(threadEndRef)}
                        </div>

                        {isScrolledUp && (
                            <button
                                type="button"
                                onClick={scrollToBottom}
                                title="Scroll to latest message"
                                aria-label="Scroll to latest message"
                                className="absolute bottom-3 right-4 z-20 w-7 h-7 rounded-full bg-elevated hover:bg-elevated-hover text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer"
                                style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.55)' }}
                            >
                                <span className="material-symbols-outlined text-[16px]">
                                    keyboard_arrow_down
                                </span>
                            </button>
                        )}
                    </div>
                )}

                {/* Exact Live ChatInputArea */}
                <div className="px-3 pb-2 pt-0.5 bg-elevated rounded-b-2xl shrink-0 border-0">
                    {children}
                </div>
            </div>
        </div>,
        document.body
    );
};
