import React, { useId } from 'react';

export interface MemoryMorphIconProps {
    size?: number | string;
    className?: string;
    color?: string;
    variant?: 'gradient' | 'cyan' | 'blue' | 'purple' | 'emerald' | 'monochrome';
    speedSec?: number;
    title?: string;
}

export const MemoryMorphIcon: React.FC<MemoryMorphIconProps> = ({
    size = 16,
    className = '',
    color,
    variant = 'gradient',
    speedSec = 4.8,
    title,
}) => {
    const rawId = useId();
    const uniqueId = `mem-morph-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

    const duration = `${speedSec}s`;

    // Colors matching dark backgrounds and project theme
    const renderGradient = () => {
        if (color) {
            return (
                <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                    <stop stopColor={color} />
                    <stop offset="1" stopColor={color} />
                </linearGradient>
            );
        }

        switch (variant) {
            case 'cyan':
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#06B6D4" />
                        <stop offset="1" stopColor="#3B82F6" />
                    </linearGradient>
                );
            case 'blue':
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#60A5FA" />
                        <stop offset="1" stopColor="#3B82F6" />
                    </linearGradient>
                );
            case 'purple':
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#A855F7" />
                        <stop offset="1" stopColor="#6366F1" />
                    </linearGradient>
                );
            case 'emerald':
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#34D399" />
                        <stop offset="1" stopColor="#10B981" />
                    </linearGradient>
                );
            case 'monochrome':
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#F1F5F9" />
                        <stop offset="1" stopColor="#94A3B8" />
                    </linearGradient>
                );
            case 'gradient':
            default:
                return (
                    <linearGradient id={uniqueId} x1="8" y1="8" x2="92" y2="92" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#16C8F4" />
                        <stop offset="0.52" stopColor="#3478F6" />
                        <stop offset="1" stopColor="#8B42F5" />
                    </linearGradient>
                );
        }
    };

    return (
        <svg
            className={`memory-morph-icon overflow-visible inline-block shrink-0 ${className}`}
            width={size}
            height={size}
            viewBox="0 0 100 100"
            role="img"
            aria-label={title || "Memory Morph Icon"}
            xmlns="http://www.w3.org/2000/svg"
        >
            {title && <title>{title}</title>}
            <defs>
                {renderGradient()}
                <style>{`
                    .${uniqueId}-tile, .${uniqueId}-node, .${uniqueId}-diamond {
                        transform-box: fill-box;
                        transform-origin: center;
                        fill: url(#${uniqueId});
                    }
                    .${uniqueId}-tile {
                        animation: ${uniqueId}-tiles ${duration} cubic-bezier(.4,0,.2,1) infinite;
                    }
                    .${uniqueId}-node {
                        animation: ${uniqueId}-nodes ${duration} cubic-bezier(.4,0,.2,1) infinite;
                    }
                    .${uniqueId}-diamond {
                        animation: ${uniqueId}-diamond ${duration} cubic-bezier(.4,0,.2,1) infinite;
                    }
                    .${uniqueId}-tile-2 { animation-delay: -0.035s; }
                    .${uniqueId}-tile-3 { animation-delay: -0.07s; }
                    .${uniqueId}-tile-4 { animation-delay: -0.105s; }
                    .${uniqueId}-node-2 { animation-delay: -0.035s; }
                    .${uniqueId}-node-3 { animation-delay: -0.07s; }
                    .${uniqueId}-node-4 { animation-delay: -0.105s; }

                    @keyframes ${uniqueId}-tiles {
                        0%, 12% { opacity: 1; transform: translate(0,0) scale(1) rotate(0deg); rx: 8px; }
                        30%, 48% { opacity: 0; transform: translate(0,0) scale(.62) rotate(45deg); rx: 50%; }
                        58%, 72% { opacity: 0; transform: translate(0,0) scale(.3) rotate(90deg); }
                        86%, 100% { opacity: 1; transform: translate(0,0) scale(1) rotate(0deg); rx: 8px; }
                    }
                    @keyframes ${uniqueId}-nodes {
                        0%, 12% { opacity: 0; transform: scale(.35); }
                        30%, 48% { opacity: 1; transform: scale(1); }
                        58%, 72% { opacity: 0; transform: scale(.25); }
                        86%, 100% { opacity: 0; transform: scale(.35); }
                    }
                    @keyframes ${uniqueId}-diamond {
                        0%, 42% { opacity: 0; transform: scale(.5) rotate(-45deg); }
                        58%, 72% { opacity: 1; transform: scale(1) rotate(0deg); }
                        86%, 100% { opacity: 0; transform: scale(.5) rotate(45deg); }
                    }
                    @media (prefers-reduced-motion: reduce) {
                        .${uniqueId}-tile, .${uniqueId}-node, .${uniqueId}-diamond { animation: none; }
                        .${uniqueId}-tile { opacity: 1; }
                        .${uniqueId}-node, .${uniqueId}-diamond { opacity: 0; }
                    }
                `}</style>
            </defs>
            {/* Four compact soft-square tiles */}
            <rect className={`${uniqueId}-tile`} x="24" y="24" width="24" height="24" rx="8" />
            <rect className={`${uniqueId}-tile ${uniqueId}-tile-2`} x="52" y="24" width="24" height="24" rx="8" />
            <rect className={`${uniqueId}-tile ${uniqueId}-tile-3`} x="24" y="52" width="24" height="24" rx="8" />
            <rect className={`${uniqueId}-tile ${uniqueId}-tile-4`} x="52" y="52" width="24" height="24" rx="8" />

            {/* Four separated, softly rounded nodes */}
            <circle className={`${uniqueId}-node`} cx="50" cy="18" r="10" />
            <circle className={`${uniqueId}-node ${uniqueId}-node-2`} cx="82" cy="50" r="10" />
            <circle className={`${uniqueId}-node ${uniqueId}-node-3`} cx="50" cy="82" r="10" />
            <circle className={`${uniqueId}-node ${uniqueId}-node-4`} cx="18" cy="50" r="10" />

            {/* Final compact diamond form */}
            <rect className={`${uniqueId}-diamond`} x="27" y="27" width="46" height="46" rx="9" />
        </svg>
    );
};
