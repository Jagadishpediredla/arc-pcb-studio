import React, { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { cn } from '../../utils/cn';

export interface LiquidSwitchProps {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    'aria-label'?: string;
    id?: string;
    size?: 'sm' | 'md';
    accentColor?: 'blue' | 'emerald' | 'violet';
    iconOn?: React.ReactNode;
    iconOff?: React.ReactNode;
    disabled?: boolean;
    className?: string;
}

const TRACK_DIMENSIONS = {
    sm: {
        track: 'h-6 w-11 p-1',
        thumb: 'h-4 w-4',
        travelX: 20,
    },
    md: {
        track: 'h-7 w-14 p-1',
        thumb: 'h-5 w-5',
        travelX: 28,
    },
} as const;

const ACCENT_CLASSES = {
    blue: 'bg-[#2563EB]',
    emerald: 'bg-[#10B981]',
    violet: 'bg-[#7C3AED]',
} as const;

export const LiquidSwitch: React.FC<LiquidSwitchProps> = ({
    checked,
    onCheckedChange,
    'aria-label': ariaLabel,
    id,
    size = 'md',
    accentColor = 'blue',
    iconOn,
    iconOff,
    disabled = false,
    className,
}) => {
    const [morphing, setMorphing] = useState(false);
    const isInitialMount = useRef(true);

    useEffect(() => {
        const timer = setTimeout(() => {
            isInitialMount.current = false;
        }, 150);
        return () => clearTimeout(timer);
    }, []);

    const dims = TRACK_DIMENSIONS[size];
    const hasIcons = Boolean(iconOn || iconOff);

    const handleClick = () => {
        if (disabled) return;
        isInitialMount.current = false;
        setMorphing(true);
        onCheckedChange(!checked);
        window.setTimeout(() => setMorphing(false), 170);
    };

    return (
        <button
            id={id}
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={handleClick}
            className={cn(
                'relative flex shrink-0 items-center rounded-full border-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 disabled:cursor-not-allowed disabled:opacity-40 select-none',
                !isInitialMount.current && 'transition-colors duration-200',
                dims.track,
                checked ? ACCENT_CLASSES[accentColor] : 'bg-elevated',
                className
            )}
        >
            <motion.span
                initial={false}
                animate={{
                    x: checked ? dims.travelX : 0,
                    scaleX: morphing ? 1.42 : 1,
                    scaleY: morphing ? 0.84 : 1,
                }}
                transition={
                    isInitialMount.current
                        ? { duration: 0 }
                        : {
                            x: { type: 'spring', stiffness: 460, damping: 28 },
                            scaleX: { duration: 0.15, ease: 'easeOut' },
                            scaleY: { duration: 0.15, ease: 'easeOut' },
                        }
                }
                className={cn(
                    'flex items-center justify-center rounded-full bg-white text-slate-900 shadow-md pointer-events-none',
                    dims.thumb
                )}
            >
                {hasIcons && (
                    <AnimatePresence mode="wait" initial={false}>
                        <motion.span
                            key={checked ? 'on' : 'off'}
                            initial={{ scale: 0.55, opacity: 0, rotate: -25 }}
                            animate={{ scale: 1, opacity: 1, rotate: 0 }}
                            exit={{ scale: 0.55, opacity: 0, rotate: 25 }}
                            transition={{ duration: 0.13 }}
                            className="flex items-center justify-center"
                        >
                            {checked ? iconOn : iconOff}
                        </motion.span>
                    </AnimatePresence>
                )}
            </motion.span>
        </button>
    );
};
