import React from 'react';

export interface CircuitSchematicIconProps {
    className?: string;
    style?: React.CSSProperties;
    accentSquare?: boolean;
}

/**
 * Custom modern Circuit / Schematic SVG icon based on circuit routing geometry.
 * Features 3 circular nodes, an interconnect bus, and a terminal square node.
 */
export const CircuitSchematicIcon: React.FC<CircuitSchematicIconProps> = ({
    className = 'w-4 h-4',
    style,
    accentSquare = false,
}) => {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className={`inline-block shrink-0 ${className}`}
            style={style}
            aria-hidden="true"
        >
            {/* Top-left node */}
            <circle cx="5.5" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="2" />
            {/* Top-right node */}
            <circle cx="18.5" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="2" />
            {/* Bottom-left node */}
            <circle cx="5.5" cy="18.5" r="2.5" stroke="currentColor" strokeWidth="2" />
            {/* Bottom-right square terminal */}
            <rect
                x="15.5"
                y="15.5"
                width="6"
                height="6"
                rx="1"
                stroke={accentSquare ? '#38BDF8' : 'currentColor'}
                strokeWidth="2"
            />
            {/* Top horizontal link */}
            <path d="M8 5.5H16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            {/* S-curve routing bus */}
            <path
                d="M5.5 8V10.5A1.5 1.5 0 0 0 7 12H17A1.5 1.5 0 0 1 18.5 13.5V15.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            {/* Bottom horizontal link */}
            <path d="M8 18.5H15.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
};
