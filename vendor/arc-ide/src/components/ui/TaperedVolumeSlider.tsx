import React, { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useSpring } from 'framer-motion';
import { cn } from '../../utils/cn';

export interface TaperedVolumeSliderProps {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    onChange: (value: number) => void;
    disabled?: boolean;
    compact?: boolean;
    showTicks?: boolean;
    formatValue?: (val: number) => string;
    accent?: 'blue' | 'emerald' | 'cyan';
    ariaLabel?: string;
    className?: string;
}

const ACCENT_PALETTE = {
    blue: {
        start: '#60A5FA',
        end: '#2563EB',
        thumbBorder: 'border-blue-400',
        tickActive: 'bg-blue-400',
        glow: '0 0 0 5px rgba(37, 99, 235, 0.22)',
    },
    emerald: {
        start: '#34D399',
        end: '#10B981',
        thumbBorder: 'border-emerald-400',
        tickActive: 'bg-emerald-400',
        glow: '0 0 0 5px rgba(16, 185, 129, 0.22)',
    },
    cyan: {
        start: '#38BDF8',
        end: '#0284C7',
        thumbBorder: 'border-sky-400',
        tickActive: 'bg-sky-400',
        glow: '0 0 0 5px rgba(56, 189, 248, 0.22)',
    },
} as const;

export const TaperedVolumeSlider: React.FC<TaperedVolumeSliderProps> = ({
    value,
    min = 0,
    max = 100,
    step = 1,
    onChange,
    disabled = false,
    compact = false,
    showTicks = true,
    formatValue,
    accent = 'blue',
    ariaLabel = 'Slider',
    className,
}) => {
    const gradId = useId().replace(/:/g, '');
    const trackRef = useRef<HTMLDivElement>(null);
    const lastXRef = useRef<number>(0);

    const [isDragging, setIsDragging] = useState(false);
    const [isHovered, setIsHovered] = useState(false);

    const range = Math.max(0.0001, max - min);
    const pct = Math.max(0, Math.min(100, ((value - min) / range) * 100));

    const springPct = useSpring(pct, { stiffness: 360, damping: 30, mass: 0.5 });
    const tilt = useSpring(0, { stiffness: 320, damping: 20 });
    const [displayPct, setDisplayPct] = useState(pct);

    useEffect(() => {
        springPct.set(pct);
    }, [pct, springPct]);

    useEffect(() => {
        return springPct.on('change', (latest) => {
            setDisplayPct(latest);
        });
    }, [springPct]);

    const quantizeValue = (rawPct: number) => {
        const rawVal = min + (rawPct / 100) * range;
        const stepped = Math.round(rawVal / step) * step;
        const decimals = step < 1 ? Math.min(3, (String(step).split('.')[1] || '').length) : 0;
        const fixed = Number(stepped.toFixed(decimals));
        return Math.max(min, Math.min(max, fixed));
    };

    const updateFromClientX = (clientX: number) => {
        if (disabled) return;
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const nextPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
        const delta = clientX - lastXRef.current;
        lastXRef.current = clientX;
        tilt.set(Math.max(-10, Math.min(10, delta * 0.65)));
        onChange(quantizeValue(nextPct));
    };

    const palette = ACCENT_PALETTE[accent];
    const trackWidth = compact ? 160 : 248;
    const clampedPct = Math.max(0, Math.min(100, displayPct));
    const thumbX = (clampedPct / 100) * trackWidth;
    const startHalf = compact ? 1.0 : 1.1;
    const endHalf = (compact ? 1.8 : 2.2) + Math.pow(clampedPct / 100, 1.15) * (compact ? 6.5 : 9.2);
    const midX = thumbX * 0.58;
    const midHalf = startHalf + (endHalf - startHalf) * 0.28;

    const ribbonPath =
        thumbX <= 1
            ? ''
            : `M 0 ${16 - startHalf} C ${midX} ${16 - midHalf}, ${thumbX * 0.85} ${16 - endHalf}, ${thumbX} ${16 - endHalf} L ${thumbX} ${16 + endHalf} C ${thumbX * 0.85} ${16 + endHalf}, ${midX} ${16 + midHalf}, 0 ${16 + startHalf} Z`;

    const formatted = formatValue ? formatValue(value) : String(value);
    const showFloatingPill = !disabled && (compact ? isDragging || isHovered : true);

    return (
        <div className={cn('w-full select-none', disabled && 'opacity-40 pointer-events-none', className)}>
            <div
                ref={trackRef}
                role="slider"
                tabIndex={disabled ? -1 : 0}
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={value}
                aria-disabled={disabled}
                onMouseEnter={() => setIsHovered(true)}
                onMouseLeave={() => setIsHovered(false)}
                onPointerDown={(e) => {
                    if (disabled) return;
                    setIsDragging(true);
                    lastXRef.current = e.clientX;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    updateFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                    if (isDragging) updateFromClientX(e.clientX);
                }}
                onPointerUp={() => {
                    setIsDragging(false);
                    tilt.set(0);
                }}
                onPointerCancel={() => {
                    setIsDragging(false);
                    tilt.set(0);
                }}
                onKeyDown={(e) => {
                    if (disabled) return;
                    const deltaStep = e.shiftKey ? step * 5 : step;
                    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        onChange(Math.min(max, Number((value + deltaStep).toFixed(3))));
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        onChange(Math.max(min, Number((value - deltaStep).toFixed(3))));
                    }
                }}
                className={cn(
                    'relative flex w-full cursor-ew-resize touch-none items-center select-none focus-visible:outline-none',
                    compact ? 'h-6' : 'h-8'
                )}
            >
                {/* Base Track */}
                <div className="h-[3px] w-full rounded-full bg-elevated" />

                {/* Flared Cubic-Bezier Tapered Ribbon */}
                <svg
                    viewBox={`0 0 ${trackWidth} 32`}
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                >
                    <defs>
                        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                            <stop offset="0%" stopColor={palette.start} />
                            <stop offset="100%" stopColor={palette.end} />
                        </linearGradient>
                    </defs>
                    {ribbonPath && <path d={ribbonPath} fill={`url(#${gradId})`} />}
                </svg>

                {/* Floating Value Pill with Sliding Odometer Digits & Velocity Tilt */}
                <div
                    style={{ left: `${clampedPct}%` }}
                    className="pointer-events-none absolute -top-7 -translate-x-1/2"
                >
                    <AnimatePresence>
                        {showFloatingPill && (
                            <motion.div
                                initial={{ opacity: 0, scale: 0.9, y: 3 }}
                                animate={{
                                    opacity: 1,
                                    scale: isDragging ? 1.08 : 1,
                                    y: isDragging ? -2 : 0,
                                }}
                                exit={{ opacity: 0, scale: 0.9, y: 3 }}
                                style={{ rotate: tilt }}
                                transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                                className={cn(
                                    'flex items-center justify-center overflow-hidden rounded-lg bg-elevated font-mono font-semibold text-text-primary shadow-[0_8px_20px_rgba(0,0,0,0.65)] border-0 tabular-nums',
                                    compact ? 'h-5 min-w-[28px] px-1.5 text-[10px]' : 'h-6 min-w-[34px] px-2 text-[11px]'
                                )}
                            >
                                {formatted.split('').map((ch, idx) => (
                                    <span
                                        key={idx}
                                        className="relative inline-flex h-4 w-[0.62em] justify-center overflow-hidden"
                                    >
                                        <AnimatePresence mode="popLayout" initial={false}>
                                            <motion.span
                                                key={`${idx}-${ch}`}
                                                initial={{ y: 8, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -8, opacity: 0 }}
                                                transition={{ duration: 0.12 }}
                                            >
                                                {ch}
                                            </motion.span>
                                        </AnimatePresence>
                                    </span>
                                ))}
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                {/* Tactile Thumb Handle */}
                <div
                    style={{ left: `${clampedPct}%` }}
                    className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                >
                    <motion.div
                        animate={{
                            scale: isDragging ? 1.18 : 1,
                            boxShadow: isDragging ? palette.glow : '0 2px 6px rgba(0, 0, 0, 0.45)',
                        }}
                        transition={{ type: 'spring', stiffness: 440, damping: 26 }}
                        className={cn(
                            'rounded-full border-[2.5px] bg-panel',
                            compact ? 'h-3.5 w-3.5' : 'h-4 w-4',
                            palette.thumbBorder
                        )}
                    />
                </div>
            </div>

            {showTicks && !compact && (
                <div className="mt-1 flex justify-between px-0.5">
                    {[0, 25, 50, 75, 100].map((mark) => (
                        <span
                            key={mark}
                            className={cn(
                                'h-1 w-[1.5px] rounded-full transition-colors',
                                pct >= mark ? palette.tickActive : 'bg-elevated'
                            )}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};
