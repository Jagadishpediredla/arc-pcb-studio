import React, { useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/cn';

export interface ReactiveDotDropzoneProps {
    cols?: number;
    rows?: number;
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    hasSelection?: boolean;
    accent?: 'blue' | 'cyan' | 'violet' | 'emerald';
    onClick?: () => void;
    onFilesSelected?: (files: FileList) => void;
    onDropFiles?: (files: FileList) => void;
    className?: string;
    children: React.ReactNode;
}

const ACCENT_STYLES = {
    blue: {
        dotActive: 'bg-blue-400',
        glowRing: 'shadow-[0_12px_32px_rgba(37,99,235,0.22)]',
    },
    cyan: {
        dotActive: 'bg-cyan-400',
        glowRing: 'shadow-[0_12px_32px_rgba(6,182,212,0.22)]',
    },
    violet: {
        dotActive: 'bg-violet-400',
        glowRing: 'shadow-[0_12px_32px_rgba(124,58,237,0.22)]',
    },
    emerald: {
        dotActive: 'bg-emerald-400',
        glowRing: 'shadow-[0_12px_32px_rgba(16,185,129,0.22)]',
    },
} as const;

export const ReactiveDotDropzone: React.FC<ReactiveDotDropzoneProps> = ({
    cols = 14,
    rows = 5,
    accept,
    multiple = false,
    disabled = false,
    hasSelection = false,
    accent = 'blue',
    onClick,
    onFilesSelected,
    onDropFiles,
    className,
    children,
}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
    const [isDragOver, setIsDragOver] = useState(false);

    const cells = useMemo(() => {
        const list: Array<{ r: number; c: number }> = [];
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                list.push({ r, c });
            }
        }
        return list;
    }, [cols, rows]);

    const updatePointerFromClient = (clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        setPointer({
            x: clientX - rect.left,
            y: clientY - rect.top,
        });
    };

    const rect = containerRef.current?.getBoundingClientRect();
    const width = rect?.width || 360;
    const height = rect?.height || 140;
    const palette = ACCENT_STYLES[accent];

    const handleContainerClick = () => {
        if (disabled) return;
        if (onClick) {
            onClick();
        } else if (onFilesSelected) {
            inputRef.current?.click();
        }
    };

    return (
        <motion.div
            ref={containerRef}
            whileTap={disabled ? undefined : { scale: 0.992 }}
            onClick={handleContainerClick}
            onPointerMove={(e) => updatePointerFromClient(e.clientX, e.clientY)}
            onPointerLeave={() => {
                if (!isDragOver) setPointer(null);
            }}
            onDragOver={(e) => {
                e.preventDefault();
                if (disabled) return;
                if (!isDragOver) setIsDragOver(true);
                updatePointerFromClient(e.clientX, e.clientY);
            }}
            onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setIsDragOver(false);
                setPointer(null);
            }}
            onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                setPointer(null);
                if (disabled) return;
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    onDropFiles?.(e.dataTransfer.files);
                }
            }}
            className={cn(
                'relative overflow-hidden rounded-xl border-0 transition-colors duration-200 cursor-pointer select-none',
                isDragOver
                    ? `bg-elevated ${palette.glowRing}`
                    : hasSelection
                      ? 'bg-elevated hover:bg-elevated'
                      : 'bg-card hover:bg-elevated',
                disabled && 'opacity-50 pointer-events-none',
                className
            )}
            style={{
                boxShadow: '0 10px 28px rgba(0, 0, 0, 0.42)',
            }}
        >
            {onFilesSelected && (
                <input
                    ref={inputRef}
                    type="file"
                    accept={accept}
                    multiple={multiple}
                    className="hidden"
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                            onFilesSelected(e.target.files);
                        }
                        e.target.value = '';
                    }}
                />
            )}

            {/* Radial Reactive Dot Matrix */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-3 grid place-items-center"
                style={{
                    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                }}
            >
                {cells.map(({ r, c }) => {
                    const cx = ((c + 0.5) / cols) * Math.max(width - 24, 1) + 12;
                    const cy = ((r + 0.5) / rows) * Math.max(height - 24, 1) + 12;
                    let proximity = 0;
                    if (pointer) {
                        const dist = Math.hypot(pointer.x - cx, pointer.y - cy);
                        const radius = isDragOver ? 96 : 74;
                        if (dist < radius) {
                            proximity = Math.pow(1 - dist / radius, 1.5);
                        }
                    }
                    const dotScale = 1 + proximity * (isDragOver ? 1.35 : 0.95);
                    const dotOpacity = 0.14 + proximity * (isDragOver ? 0.8 : 0.58);

                    return (
                        <span
                            key={`${r}-${c}`}
                            className={cn(
                                'h-1 w-1 rounded-full transition-colors duration-150',
                                proximity > 0.28 || isDragOver || hasSelection
                                    ? palette.dotActive
                                    : 'bg-slate-400'
                            )}
                            style={{
                                transform: `scale(${dotScale.toFixed(2)})`,
                                opacity: Math.min(1, dotOpacity),
                            }}
                        />
                    );
                })}
            </div>

            {/* Subtle top hairline reflection */}
            <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent"
            />

            {/* Foreground Dropzone Content */}
            <div className="relative z-10 flex flex-col items-center justify-center text-center">
                {children}
            </div>
        </motion.div>
    );
};
