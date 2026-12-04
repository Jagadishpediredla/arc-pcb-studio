import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { ChatMessage } from '../../../types';
import { chatSessionCache, INITIAL_BOTTOM_WINDOW } from '../../../store/chatSessionCache';

export interface UseChatScrollManagerProps {
    history: ChatMessage[];
    activeSessionId?: string;
    sessionIdRef: React.MutableRefObject<string | undefined>;
    historyRef: React.MutableRefObject<ChatMessage[]>;
}

export function useChatScrollManager({
    history,
    activeSessionId,
    sessionIdRef,
    historyRef,
}: UseChatScrollManagerProps) {
    const chatContainerRef = useRef<HTMLDivElement | null>(null);
    const scrollAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
    const scrollHideTimerRef = useRef<NodeJS.Timeout | null>(null);
    const lastScrollTopRef = useRef<number>(0);
    const lastScrollHeightRef = useRef<number>(0);
    const lastScrollHeightRef = useRef<number>(0);
    const isAtBottomRef = useRef<boolean>(true);
    const hasScrolledInitiallyRef = useRef<boolean>(false);
    const programmaticScrollUntilRef = useRef<number>(0);

    const [isAtBottom, setIsAtBottom] = useState<boolean>(true);
    const [isScrolledUp, setIsScrolledUp] = useState<boolean>(false);
    const [visibleWindowCount, setVisibleWindowCount] = useState<number>(INITIAL_BOTTOM_WINDOW);

    const followChatBottom = useCallback((immediate = false) => {
        const container = chatContainerRef.current;
        if (!container) return;
        if (!historyRef.current || historyRef.current.length === 0) return;
        if (!immediate && !isAtBottomRef.current) return;
        programmaticScrollUntilRef.current = performance.now() + 120;
        container.scrollTop = container.scrollHeight;
    }, [historyRef]);

    const scrollToBottom = useCallback(() => {
        const container = chatContainerRef.current;
        if (!container) return;
        isAtBottomRef.current = true;
        setIsAtBottom(true);
        setIsScrolledUp(false);
        programmaticScrollUntilRef.current = performance.now() + 200;
        container.scrollTop = container.scrollHeight;
        requestAnimationFrame(() => {
            if (chatContainerRef.current) {
                chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
            }
        });
        setTimeout(() => {
            if (chatContainerRef.current) {
                chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
            }
        }, 50);
        setTimeout(() => {
            if (chatContainerRef.current) {
                chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
            }
        }, 150);
    }, []);

    useEffect(() => {
        const onForceScrollBottom = () => {
            scrollToBottom();
        };
        window.addEventListener('app-chat-scroll-to-bottom', onForceScrollBottom);
        return () => window.removeEventListener('app-chat-scroll-to-bottom', onForceScrollBottom);
    }, [scrollToBottom]);

    const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        const target = e.currentTarget;
        const { scrollTop, scrollHeight, clientHeight } = target;
        const distFromBottom = scrollHeight - clientHeight - scrollTop;
        const prevScrollTop = lastScrollTopRef.current;
        const prevScrollHeight = lastScrollHeightRef.current;
        lastScrollTopRef.current = scrollTop;
        lastScrollHeightRef.current = scrollHeight;

        const isProgrammatic = performance.now() < programmaticScrollUntilRef.current;
        const contentShrank = prevScrollHeight > 0 && scrollHeight < prevScrollHeight - 1;
        const userScrollingUp = !isProgrammatic && !contentShrank && scrollTop < prevScrollTop - 2;
        // Generous tolerance during damped smooth-chase streaming; yield instantly on upward user scroll
        const atBottom = userScrollingUp
            ? distFromBottom < 24
            : (isProgrammatic ? true : distFromBottom < 64);
        isAtBottomRef.current = atBottom;
        if (isAtBottom !== atBottom) {
            setIsAtBottom(atBottom);
        }

        // At the bottom: immediately hide scroll-down button
        if (atBottom) {
            if (scrollHideTimerRef.current) clearTimeout(scrollHideTimerRef.current);
            setIsScrolledUp(false);
        } else {
            const isScrollingDown = scrollTop > prevScrollTop + 4;
            const isScrollingUp = scrollTop < prevScrollTop - 4;

            if (isScrollingUp) {
                if (scrollHideTimerRef.current) clearTimeout(scrollHideTimerRef.current);
                setIsScrolledUp(false);
            } else if (isScrollingDown && distFromBottom > 100) {
                setIsScrolledUp(true);
                if (scrollHideTimerRef.current) clearTimeout(scrollHideTimerRef.current);
                scrollHideTimerRef.current = setTimeout(() => {
                    setIsScrolledUp(false);
                }, 2000);
            }
        }

        // Progressive upward lazy-load (Discord / Slack pattern):
        // Only trigger when NOT at bottom, actively scrolling UP, close to top, and container has valid scrollable content.
        const isScrollingUp = scrollTop < prevScrollTop - 2;
        if (!atBottom && isScrollingUp && scrollTop < 250 && scrollHeight > clientHeight + 100 && sessionIdRef.current) {
            const total = historyRef.current.length;
            const currentVisible = chatSessionCache.getVisibleCount(sessionIdRef.current, INITIAL_BOTTOM_WINDOW);
            if (currentVisible < total) {
                const nextVisible = Math.min(total, currentVisible + 35);
                chatSessionCache.setVisibleCount(sessionIdRef.current, nextVisible);
                if (chatContainerRef.current) {
                    scrollAnchorRef.current = {
                        prevScrollHeight: chatContainerRef.current.scrollHeight,
                        prevScrollTop: chatContainerRef.current.scrollTop,
                    };
                }
                setVisibleWindowCount(nextVisible);
            }
        }

        // Save scroll position per session in RAM: -1 means strictly at bottom
        if (sessionIdRef.current) {
            if (atBottom) {
                chatSessionCache.setScrollTop(sessionIdRef.current, -1);
            } else if (scrollTop > 0) {
                chatSessionCache.setScrollTop(sessionIdRef.current, scrollTop);
            }
        }
    }, [isAtBottom, sessionIdRef, historyRef]);

    useEffect(() => {
        hasScrolledInitiallyRef.current = false;
    }, [activeSessionId]);

    // Sync window count with cache when session changes or new messages arrive
    useEffect(() => {
        if (!activeSessionId) return;
        const total = history.length;
        const currentVisible = chatSessionCache.getVisibleCount(activeSessionId, INITIAL_BOTTOM_WINDOW);
        if (total <= INITIAL_BOTTOM_WINDOW) {
            setVisibleWindowCount(total);
        } else {
            setVisibleWindowCount(currentVisible);
        }
    }, [activeSessionId, history.length]);

    // Scroll anchoring when older messages are prepended on upward scroll
    useLayoutEffect(() => {
        if (scrollAnchorRef.current && chatContainerRef.current) {
            const { prevScrollHeight, prevScrollTop } = scrollAnchorRef.current;
            const currentScrollHeight = chatContainerRef.current.scrollHeight;
            const delta = currentScrollHeight - prevScrollHeight;
            if (delta > 0) {
                chatContainerRef.current.scrollTop = prevScrollTop + delta;
            }
            scrollAnchorRef.current = null;
        }
    }, [visibleWindowCount]);

    // Also follow on history changes (new messages arriving)
    useEffect(() => {
        if (history.length > 0 && isAtBottomRef.current) {
            followChatBottom();
        }
    }, [history.length, followChatBottom]);

    // Pin to absolute bottom synchronously before browser paint on session switch, restart, or history changes
    useLayoutEffect(() => {
        const container = chatContainerRef.current;
        if (!container || !activeSessionId) return;

        if (history.length === 0) {
            container.scrollTop = 0;
            isAtBottomRef.current = true;
            setIsAtBottom(true);
            setIsScrolledUp(false);
            return;
        }

        const isShortChat = container.scrollHeight <= container.clientHeight + 20;

        // On initial app boot or session mount, anchor properly: top for short chats, bottom for overflowing chats.
        // Only mark initialized once messages exist and container has measured height so late hydration still scrolls to bottom.
        if (!hasScrolledInitiallyRef.current) {
            if (history.length > 0 && container.clientHeight > 0) {
                hasScrolledInitiallyRef.current = true;
            }
            if (isShortChat) {
                container.scrollTop = 0;
            } else {
                isAtBottomRef.current = true;
                setIsAtBottom(true);
                setIsScrolledUp(false);
                container.scrollTop = container.scrollHeight;
            }
            return;
        }

        const savedScroll = chatSessionCache.getScrollTop(activeSessionId);
        if (savedScroll !== undefined && savedScroll > 0) {
            isAtBottomRef.current = false;
            setIsAtBottom(false);
            container.scrollTop = savedScroll;
        } else if (isShortChat) {
            container.scrollTop = 0;
        } else {
            isAtBottomRef.current = true;
            setIsAtBottom(true);
            setIsScrolledUp(false);
            container.scrollTop = container.scrollHeight;
        }
    }, [activeSessionId, history.length]);

    useLayoutEffect(() => {
        const container = chatContainerRef.current;
        if (!container) return;
        if (history.length === 0 || container.scrollHeight <= container.clientHeight + 20) {
            container.scrollTop = 0;
        } else if (isAtBottomRef.current) {
            container.scrollTop = container.scrollHeight;
        }
    }, [history.length]);

    // Keep scroll pinned to bottom whenever layout/content size changes (e.g. Monaco, images, math blocks load)
    useLayoutEffect(() => {
        const container = chatContainerRef.current;
        if (!container || typeof ResizeObserver === 'undefined') return;

        let pendingRaf: number | null = null;
        const observed = new WeakSet<Element>();
        const observeChild = (node: Element) => {
            if (!observed.has(node)) {
                observed.add(node);
                observer.observe(node);
            }
        };

        const updateScroll = () => {
            pendingRaf = null;
            const el = chatContainerRef.current;
            if (!el || !isAtBottomRef.current) return;
            if (!historyRef.current || historyRef.current.length === 0) return;
            const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
            const delta = targetTop - el.scrollTop;
            if (delta <= 0.5) return;

            programmaticScrollUntilRef.current = performance.now() + 120;
            el.scrollTop = targetTop;
        };

        const observer = new ResizeObserver(() => {
            if (pendingRaf === null && isAtBottomRef.current) {
                pendingRaf = requestAnimationFrame(updateScroll);
            }
        });

        observer.observe(container);
        Array.from(container.children).forEach(observeChild);

        let mutationObserver: MutationObserver | null = null;
        if (typeof MutationObserver !== 'undefined') {
            mutationObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    m.addedNodes.forEach((n) => {
                        if (n.nodeType === 1) observeChild(n as Element);
                    });
                }
                if (pendingRaf === null && isAtBottomRef.current) {
                    pendingRaf = requestAnimationFrame(updateScroll);
                }
            });
            mutationObserver.observe(container, { childList: true });
        }

        return () => {
            observer.disconnect();
            mutationObserver?.disconnect();
            if (pendingRaf !== null) {
                cancelAnimationFrame(pendingRaf);
            }
        };
    }, [activeSessionId, history.length > 0]);

    return {
        chatContainerRef,
        hasScrolledInitiallyRef,
        isAtBottom,
        isScrolledUp,
        visibleWindowCount,
        setVisibleWindowCount,
        handleScroll,
        followChatBottom,
        scrollToBottom,
    };
}
