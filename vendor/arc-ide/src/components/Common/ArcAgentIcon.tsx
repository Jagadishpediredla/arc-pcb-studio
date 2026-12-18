import React from 'react';

export const ArcAgentIcon: React.FC<{ size?: number; className?: string }> = ({ size = 16, className = 'text-cyan-400' }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={"shrink-0 " + className}>
        <path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
    </svg>
);
