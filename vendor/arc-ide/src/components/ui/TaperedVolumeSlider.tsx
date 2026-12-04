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
    showValuePill?: boolean;
    formatValue?: (val: number) => string;
    accent?: 'blue' | 'emerald' | 'cyan';
    ariaLabel?: string;
    className?: string;
}

const ACCENT_PALETTE = {
    blue: {
        start: '#2563EB',
        end: '#60A5FA',
        tickActive: 'bg-blue-400',
        glowColor: 'rgba(59, 130, 246, 0.28)',
    },
    emerald: {
        start: '#059669',
        end: '#34D399',
        tickActive: 'bg-emerald-400',
        glowColor: 'rgba(16, 185, 129, 0.28)',
    },
    cyan: {
        start: '#0284C7',
        end: '#38BDF8',
        tickActive: 'bg-sky-400',
        glowColor: 'rgba(56, 189, 248, 0.28)',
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
    showValuePill = true,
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
    const [trackWidthPx, setTrackWidthPx] = useState<number>(compact ? 160 : 248);

    useEffect(() => {
        const el = trackRef.current;
        if (!el) return;
        const updateWidth = () => {
            const w = el.clientWidth;
            if (w > 0) setTrackWidthPx(w);
        };
        updateWidth();
        const ro = new ResizeObserver(updateWidth);
        ro.observe(el);
        return () => ro.disconnect();
    }, [compact]);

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
    const trackWidth = Math.max(24, trackWidthPx);
    const trackHeight = compact ? 24 : 32;
    const cy = trackHeight / 2;
    const clampedPct = Math.max(0, Math.min(100, displayPct));
    const thumbX = (clampedPct / 100) * trackWidth;

    const baseThumbR = compact ? 6.75 : 8.25;
    const thumbR = isDragging ? baseThumbR * 1.1 : baseThumbR;
    const ringWidth = compact ? 2.35 : 2.75;
    const innerR = Math.max(2, thumbR - ringWidth);
    const startHalf = 1.5;
    const endHalf = thumbR;

    const cp1X = thumbX * 0.48;
    const cp1TopY = cy - (startHalf + (endHalf - startHalf) * 0.25);
    const cp1BotY = cy + (startHalf + (endHalf - startHalf) * 0.25);
    const neckLen = Math.min(thumbX * 0.34, endHalf * 2.1);
    const cp2X = Math.max(0, thumbX - neckLen);

    // Unified tangent-continuous tapered ribbon + circular thumb head
    const ribbonPath =
        thumbX <= startHalf
            ? ''
            : [
                  `M 0 ${cy - startHalf}`,
                  `C ${cp1X} ${cp1TopY}, ${cp2X} ${cy - endHalf}, ${thumbX} ${cy - endHalf}`,
                  `A ${endHalf} ${endHalf} 0 0 1 ${thumbX} ${cy + endHalf}`,
                  `C ${cp2X} ${cy + endHalf}, ${cp1X} ${cp1BotY}, 0 ${cy + startHalf}`,
                  `A ${startHalf} ${startHalf} 0 0 1 0 ${cy - startHalf}`,
                  'Z',
              ].join(' ');

    const formatted = formatValue ? formatValue(value) : String(value);
    const shouldShowFloatingPill =
        showValuePill && !disabled && (compact ? isDragging || isHovered : true);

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
                {/* Base Unfilled Track */}
                <div className="h-[3px] w-full rounded-full bg-elevated" />

                {/* 1:1 Pixel Unified Tapered Ribbon & Merged Thumb Ball */}
                <svg
                    viewBox={`0 0 ${trackWidth} ${trackHeight}`}
                    className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                >
                    <defs>
                        <linearGradient
                            id={gradId}
                            gradientUnits="userSpaceOnUse"
                            x1="0"
                            y1="0"
                            x2={String(Math.max(thumbX + thumbR, 16))}
                            y2="0"
                        >
                            <stop offset="0%" stopColor={palette.start} />
                            <stop offset="100%" stopColor={palette.end} />
                        </linearGradient>
                    </defs>

                    {isDragging && (
                        <circle
                            cx={thumbX}
                            cy={cy}
                            r={thumbR + 4.5}
                            fill={palette.glowColor}
                        />
                    )}

                    {ribbonPath && <path d={ribbonPath} fill={`url(#${gradId})`} />}

                    {thumbX < thumbR * 1.25 && (
                        <circle
                            cx={thumbX}
                            cy={cy}
                            r={thumbR}
                            fill={`url(#${gradId})`}
                        />
                    )}

                    {/* Inner Dark Core of the Merged Thumb Ball */}
                    <circle
                        cx={thumbX}
                        cy={cy}
                        r={innerR}
                        style={{ fill: 'var(--bg-panel, #0B0E14)' }}
                    />
                </svg>

                {/* Single Floating Value Pill (No Per-Character Clipping) */}
                <div
                    style={{ left: `${clampedPct}%` }}
                    className="pointer-events-none absolute -top-7 -translate-x-1/2"
                >
                    <AnimatePresence>
                        {shouldShowFloatingPill && (
                            <motion.div
                                initial={{ opacity: 0, scale: 0.9, y: 3 }}
                                animate={{
                                    opacity: 1,
                                    scale: isDragging ? 1.06 : 1,
                                    y: isDragging ? -2 : 0,
                                }}
                                exit={{ opacity: 0, scale: 0.9, y: 3 }}
                                style={{ rotate: tilt }}
                                transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                                className={cn(
                                    'inline-flex items-center justify-center rounded-lg bg-elevated font-mono font-semibold text-text-primary shadow-[0_8px_20px_rgba(0,0,0,0.65)] border-0 tabular-nums whitespace-nowrap',
                                    compact
                                        ? 'h-5 min-w-[32px] px-2 text-[10px]'
                                        : 'h-6 min-w-[40px] px-2.5 text-[11px]'
                                )}
                            >
                                <span className="leading-none">{formatted}</span>
                            </motion.div>
                        )}
                    </AnimatePresence>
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
