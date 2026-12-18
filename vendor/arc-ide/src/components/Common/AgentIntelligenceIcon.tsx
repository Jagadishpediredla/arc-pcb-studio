import React from 'react';

interface AgentIntelligenceIconProps {
    className?: string;
    style?: React.CSSProperties;
}

/**
 * Custom modern AI Agent Intelligence SVG icon.
 * Replaces generic Material "psychology" icon across Arc IDE.
 * Clean, geometric neural agent core with interconnected synaptic nodes.
 */
export const AgentIntelligenceIcon: React.FC<AgentIntelligenceIconProps> = ({ 
    className = 'w-3.5 h-3.5', 
    style 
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
            {/* Hexagonal neural core */}
            <path
                d="M12 2.5L20 7.1V16.9L12 21.5L4 16.9V7.1L12 2.5Z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.9"
            />
            {/* Central Intelligence Node */}
            <circle cx="12" cy="12" r="2.2" fill="currentColor" />
            {/* Synaptic interconnects */}
            <path
                d="M12 4.5V9.8M12 14.2V19.5M5.8 8.1L10.2 10.8M13.8 13.2L18.2 15.9M18.2 8.1L13.8 10.8M10.2 13.2L5.8 15.9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
            />
            {/* Neural satellite nodes */}
            <circle cx="12" cy="4.5" r="1.1" fill="currentColor" />
            <circle cx="18.2" cy="8.1" r="1.1" fill="currentColor" />
            <circle cx="18.2" cy="15.9" r="1.1" fill="currentColor" />
            <circle cx="12" cy="19.5" r="1.1" fill="currentColor" />
            <circle cx="5.8" cy="15.9" r="1.1" fill="currentColor" />
            <circle cx="5.8" cy="8.1" r="1.1" fill="currentColor" />
        </svg>
    );
};
