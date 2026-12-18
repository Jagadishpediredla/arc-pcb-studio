import React from 'react';

export interface KicadIconProps {
    className?: string;
    style?: React.CSSProperties;
    size?: number;
    monochrome?: boolean;
}

/**
 * Official vector SVG icon for KiCad EDA.
 * Clean, crisp vector graphic featuring the KiCad frame, serif Ki typography, and signature orange node dot.
 */
export const KicadIcon: React.FC<KicadIconProps> = ({
    className = 'w-4 h-4',
    style,
    size,
    monochrome = false,
}) => {
    const frameColor = monochrome ? 'currentColor' : '#2552B5';
    const dotColor = monochrome ? 'currentColor' : '#F97316';
    const glyphColor = monochrome ? '#12151D' : '#FFFFFF';

    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className={`inline-block shrink-0 ${className}`}
            style={{ ...(size ? { width: size, height: size } : {}), ...style }}
            aria-label="KiCad"
        >
            {/* Rounded square container */}
            <rect x="2.5" y="3.5" width="18" height="18" rx="2.5" fill={frameColor} />

            {/* Serif letter 'K' */}
            <path
                d="M4.8 7.2h3.2v.9h-.9v7.8h.9v.9H4.8v-.9h.9V8.1h-.9v-.9zm2.4 4.8l3.9-4.8h3.3l-4.4 5 4.8 5.6h-3.1l-3.6-4.5-.9.9v3.6h-.9V12z"
                fill={glyphColor}
            />

            {/* Serif letter 'i' stem */}
            <path
                d="M15.4 10.5h3.1v.9h-.8v5.3h.8v.9h-3.1v-.9h.8v-5.3h-.8v-.9z"
                fill={glyphColor}
            />

            {/* Iconic KiCad orange dot */}
            <circle cx="17.2" cy="3.5" r="2.5" fill={dotColor} />
        </svg>
    );
};
