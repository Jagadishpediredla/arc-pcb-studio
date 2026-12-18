import React, { useEffect, useState } from 'react';
import { AnimatePresence, LazyMotion, domAnimation, m, motion, Transition } from 'framer-motion';

/**
 * SOTA Hardware-Accelerated Spring & Micro-Interaction Presets
 * Uses Framer Motion's lightweight `domAnimation` feature bundle (`m` component)
 * for 120fps compositor-driven transitions with zero layout-projection bloat.
 */
export const NO_BOUNCE_EASE = [0.22, 1, 0.36, 1] as const;

export const NO_BOUNCE_TRANSITION: Transition = {
    duration: 0.1,
    ease: NO_BOUNCE_EASE,
};

export const NO_BOUNCE_LAYOUT_TRANSITION: Transition = {
    duration: 0.1,
    ease: NO_BOUNCE_EASE,
    layout: { duration: 0.1, ease: NO_BOUNCE_EASE },
};

export const SOTA_SPRING_MODAL: Transition = {
    duration: 0.08,
    ease: [0.16, 1, 0.3, 1],
};

export const SOTA_SPRING_PALETTE: Transition = {
    duration: 0.06,
    ease: [0.16, 1, 0.3, 1],
};

export const SOTA_EXIT_FAST: Transition = {
    duration: 0.07,
    ease: [0.32, 0, 0.67, 0],
};

export const SOTA_BACKDROP_TRANSITION: Transition = {
    duration: 0.06,
    ease: [0.16, 1, 0.3, 1],
};

export interface ZeroBouncePopoverProps {
    direction?: 'up' | 'down';
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
    'data-mcad-style-popover'?: string;
}

export const ZeroBouncePopover: React.FC<ZeroBouncePopoverProps> = ({
    direction = 'up',
    className,
    style,
    children,
    ...rest
}) => {
    const offsetY = direction === 'up' ? 4 : -4;
    return (
        <motion.div
            initial={{ opacity: 0, y: offsetY }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: offsetY }}
            transition={NO_BOUNCE_TRANSITION}
            style={{
                transformOrigin: direction === 'up' ? 'bottom center' : 'top center',
                ...style,
            }}
            data-canvas-wheel-ignore="true"
            className={className}
            {...(rest as any)}
        >
            {children}
        </motion.div>
    );
};

/**
 * Tracks whether a lazy modal has been opened at least once.
 * Preserves 0ms app boot time (chunk is not loaded until first open),
 * while keeping the component mounted afterward so `<AnimatePresence>`
 * can play smooth exit animations when `isOpen` transitions to `false`.
 */
export function useOpenedOnce(isOpen: boolean): boolean {
    const [everOpened, setEverOpened] = useState(isOpen);
    useEffect(() => {
        if (isOpen && !everOpened) {
            setEverOpened(true);
        }
    }, [isOpen, everOpened]);
    return everOpened || isOpen;
}

/**
 * Automatically notifies native child webviews to hide while a modal overlay is open,
 * preventing OS-level child webviews from rendering on top of modal dialogs.
 */
export function useNativeOverlaySync(isOpen: boolean): void {
    useEffect(() => {
        if (isOpen) {
            window.dispatchEvent(new CustomEvent('arc-native-overlay-hide'));
            return () => {
                window.dispatchEvent(new CustomEvent('arc-native-overlay-show'));
            };
        }
    }, [isOpen]);
}

/**
 * Viewport collision clamping for attached popups, dropdowns, and context menus.
 * Prevents menus from clipping off the right or bottom edges of the window.
 */
export function clampPopoverPosition(
    x: number,
    y: number,
    menuWidth = 240,
    menuHeight = 260,
    padding = 12
): { left: number; top: number; originX: 'left' | 'right'; originY: 'top' | 'bottom' } {
    if (typeof window === 'undefined') {
        return { left: x, top: y, originX: 'left', originY: 'top' };
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const flipX = x + menuWidth + padding > vw;
    const flipY = y + menuHeight + padding > vh;

    const left = Math.max(padding, Math.min(vw - menuWidth - padding, flipX ? x - menuWidth : x));
    const top = Math.max(padding, Math.min(vh - menuHeight - padding, flipY ? y - menuHeight : y));

    return {
        left,
        top,
        originX: flipX ? 'right' : 'left',
        originY: flipY ? 'bottom' : 'top',
    };
}

export { AnimatePresence, LazyMotion, domAnimation, m };
