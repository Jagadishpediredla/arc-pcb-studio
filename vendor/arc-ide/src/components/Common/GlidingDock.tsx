import React, { useCallback, useRef, useState } from 'react';
import {
    AnimatePresence,
    motion,
    useMotionTemplate,
    useMotionValue,
    useSpring,
} from 'framer-motion';
import { cn } from '../../utils/cn';

export interface GlidingDockContextValue {
    dockId: string;
    hoveredId: string | null;
    registerItem: (id: string, el: HTMLElement | null) => void;
    onHoverItem: (id: string | null, tooltip?: string) => void;
}

const GlidingDockContext = React.createContext<GlidingDockContextValue | null>(null);

export function useGlidingDockItem(id: string, tooltip?: string) {
    const ctx = React.useContext(GlidingDockContext);
    const refCb = useCallback(
        (el: HTMLElement | null) => {
            ctx?.registerItem(id, el);
        },
        [ctx, id]
    );
    const isHovered = ctx?.hoveredId === id;
    const hoverProps = {
        onMouseEnter: () => ctx?.onHoverItem(id, tooltip),
        onFocus: () => ctx?.onHoverItem(id, tooltip),
    };
    return { refCb, isHovered, hoverProps, dockId: ctx?.dockId };
}

export interface GlidingDockProps extends React.HTMLAttributes<HTMLDivElement> {
    dockId: string;
    tooltipSide?: 'top' | 'bottom';
    compact?: boolean;
    hideSheen?: boolean;
    children: React.ReactNode;
}

export const GlidingDock: React.FC<GlidingDockProps> = ({
    dockId,
    tooltipSide = 'top',
    compact = false,
    hideSheen = false,
    className,
    children,
    ...rest
}) => {
    const railRef = useRef<HTMLDivElement>(null);
    const itemsRef = useRef<Map<string, HTMLElement>>(new Map());
    const prevCenterXRef = useRef<number>(0);

    const [hovered, setHovered] = useState<{
        id: string;
        label: string;
        centerOffset: number;
        dir: 1 | -1;
    } | null>(null);

    const sheenX = useMotionValue(-120);
    const sheenY = useMotionValue(20);
    const sheenOpacity = useSpring(0, { stiffness: 300, damping: 28 });
    const sheenGradient = useMotionTemplate`radial-gradient(110px circle at ${sheenX}px ${sheenY}px, rgba(255, 255, 255, 0.14), transparent 72%)`;

    const registerItem = useCallback((id: string, el: HTMLElement | null) => {
        if (el) itemsRef.current.set(id, el);
        else itemsRef.current.delete(id);
    }, []);

    const onHoverItem = useCallback((id: string | null, tooltip?: string) => {
        if (!id || !tooltip) {
            setHovered(null);
            return;
        }
        const railEl = railRef.current;
        const itemEl = itemsRef.current.get(id);
        if (!railEl || !itemEl) {
            setHovered({ id, label: tooltip, centerOffset: 0, dir: 1 });
            return;
        }
        const railRect = railEl.getBoundingClientRect();
        const itemRect = itemEl.getBoundingClientRect();
        const itemCenter = itemRect.left + itemRect.width / 2;
        const railCenter = railRect.left + railRect.width / 2;
        const centerOffset = itemCenter - railCenter;
        const dir: 1 | -1 = centerOffset >= prevCenterXRef.current ? 1 : -1;
        prevCenterXRef.current = centerOffset;
        setHovered({ id, label: tooltip, centerOffset, dir });
    }, []);

    return (
        <GlidingDockContext.Provider
            value={{
                dockId,
                hoveredId: hovered?.id ?? null,
                registerItem,
                onHoverItem,
            }}
        >
            <div
                ref={railRef}
                onMouseMove={(e) => {
                    if (hideSheen) return;
                    const rect = railRef.current?.getBoundingClientRect();
                    if (!rect) return;
                    sheenX.set(e.clientX - rect.left);
                    sheenY.set(e.clientY - rect.top);
                    sheenOpacity.set(1);
                }}
                onMouseLeave={() => {
                    setHovered(null);
                    if (!hideSheen) sheenOpacity.set(0);
                }}
                className={cn(
                    'relative flex items-center border-0 bg-card shadow-[0_12px_34px_rgba(0,0,0,0.65)] select-none',
                    compact ? 'h-9 rounded-xl px-1.5 gap-1' : 'h-10 rounded-xl p-1 gap-1',
                    className
                )}
                {...rest}
            >
                {/* Pointer-tracking glossy sheen */}
                {!hideSheen && (
                    <motion.span
                        aria-hidden="true"
                        style={{ background: sheenGradient, opacity: sheenOpacity }}
                        className="pointer-events-none absolute inset-0 rounded-xl"
                    />
                )}

                {/* Continuous Gliding Tooltip with Directional Blur-Morph Label */}
                <div
                    className={cn(
                        'pointer-events-none absolute left-1/2 -translate-x-1/2 z-40',
                        tooltipSide === 'top' ? '-top-9' : '-bottom-9'
                    )}
                >
                    <AnimatePresence>
                        {hovered && (
                            <motion.div
                                key="gliding-tooltip"
                                initial={{
                                    opacity: 0,
                                    y: tooltipSide === 'top' ? 6 : -6,
                                    scale: 0.92,
                                    filter: 'blur(5px)',
                                    x: hovered.centerOffset,
                                }}
                                animate={{
                                    opacity: 1,
                                    y: 0,
                                    scale: 1,
                                    filter: 'blur(0px)',
                                    x: hovered.centerOffset,
                                }}
                                exit={{
                                    opacity: 0,
                                    y: tooltipSide === 'top' ? 5 : -5,
                                    scale: 0.92,
                                    filter: 'blur(5px)',
                                }}
                                transition={{
                                    x: { type: 'spring', stiffness: 420, damping: 34 },
                                    opacity: { duration: 0.15 },
                                    scale: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
                                    filter: { duration: 0.16 },
                                }}
                                className="relative flex items-center justify-center whitespace-nowrap rounded-lg bg-panel px-2.5 py-1 text-[11px] font-medium text-text-primary shadow-[0_10px_24px_rgba(0,0,0,0.75)] border-0"
                            >
                                <AnimatePresence mode="popLayout" initial={false}>
                                    <motion.span
                                        key={hovered.id}
                                        initial={{ opacity: 0, x: hovered.dir * 8, filter: 'blur(3px)' }}
                                        animate={{ opacity: 1, x: 0, filter: 'blur(0px)' }}
                                        exit={{ opacity: 0, x: -hovered.dir * 8, filter: 'blur(3px)' }}
                                        transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                                        className="relative z-10 inline-block"
                                    >
                                        {hovered.label}
                                    </motion.span>
                                </AnimatePresence>
                                <span
                                    className={cn(
                                        'absolute left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 bg-panel',
                                        tooltipSide === 'top' ? '-bottom-1' : '-top-1'
                                    )}
                                />
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                {children}
            </div>
        </GlidingDockContext.Provider>
    );
};

export interface GlidingDockButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    itemId: string;
    tooltip?: string;
    active?: boolean;
    activeTone?: 'blue' | 'emerald' | 'violet' | 'cyan' | 'amber' | 'slate';
    children: React.ReactNode;
    disableBounce?: boolean;
}

const ACTIVE_BG = {
    blue: 'bg-[#2563EB] text-white shadow-sm',
    emerald: 'bg-[#10B981] text-white shadow-sm',
    violet: 'bg-[#7C3AED] text-white shadow-sm',
    cyan: 'bg-[#06B6D4] text-white shadow-sm',
    amber: 'bg-[#F59E0B] text-white shadow-sm',
    slate: 'bg-elevated text-text-primary shadow-sm',
} as const;

export const GlidingDockButton: React.FC<GlidingDockButtonProps> = ({
    itemId,
    tooltip,
    active = false,
    activeTone = 'blue',
    className,
    children,
    disabled,
    disableBounce = false,
    ...props
}) => {
    const { refCb, isHovered, hoverProps, dockId } = useGlidingDockItem(itemId, tooltip);

    return (
        <motion.button
            ref={refCb}
            type="button"
            disabled={disabled}
            {...hoverProps}
            className={cn(
                'relative z-10 flex items-center justify-center rounded-lg border-0 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed outline-none overflow-hidden',
                active
                    ? ACTIVE_BG[activeTone]
                    : 'bg-transparent text-text-secondary hover:text-white',
                className
            )}
            {...(props as any)}
        >
            {isHovered && !active && !disabled && !disableBounce && (
                <motion.span
                    layoutId={`${dockId || 'dock'}-hover-lens`}
                    transition={{ duration: 0.1, ease: [0.16, 1, 0.3, 1] }}
                    className="pointer-events-none absolute inset-0 rounded-lg bg-elevated"
                />
            )}
            <span className="relative z-10 flex items-center justify-center gap-1.5 w-full min-w-0 h-full overflow-hidden">
                {children}
            </span>
        </motion.button>
    );
};
