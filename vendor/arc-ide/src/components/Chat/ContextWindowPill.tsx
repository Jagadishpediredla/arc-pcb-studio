import React from 'react';

interface ContextWindowPillProps {
    percentage?: number;
    normalTokens?: number;
    cachedTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
}

export const ContextWindowPill: React.FC<ContextWindowPillProps> = ({ 
    percentage = 0,
    normalTokens,
    cachedTokens,
    outputTokens,
    totalTokens
}) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percentage)));

    const formatK = (n: number) => {
        if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
        if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
        return `${n}`;
    };

    const hasDetailedTokens = (normalTokens !== undefined && normalTokens > 0) || 
                              (cachedTokens !== undefined && cachedTokens > 0) || 
                              (outputTokens !== undefined && outputTokens > 0);

    return (
        <div className="w-full space-y-2 select-none">
            <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-primary">data_usage</span>
                    <span className="text-[11px] font-bold text-text-primary uppercase tracking-wider">Context Window</span>
                </div>
                <div className="flex items-center gap-1">
                    <span className="font-mono text-xs font-bold text-text-primary">{clamped}%</span>
                    {totalTokens !== undefined && totalTokens > 0 && (
                        <span className="text-[10px] text-text-tertiary font-mono">({formatK(totalTokens)})</span>
                    )}
                </div>
            </div>

            {/* Segmented / Progress Bar */}
            <div className="w-full h-2 bg-app rounded-full overflow-hidden flex border-0 shadow-inner">
                {cachedTokens && cachedTokens > 0 && totalTokens && totalTokens > 0 ? (
                    <>
                        {/* Cached Input Segment (Cyan) */}
                        <div 
                            style={{ width: `${Math.min(100, (cachedTokens / totalTokens) * clamped)}%` }} 
                            className="h-full bg-cyan-400 transition-all duration-300"
                            title={`Cached Input: ${cachedTokens} tokens`}
                        />
                        {/* Normal Input Segment (Blue) */}
                        <div 
                            style={{ width: `${Math.min(100, ((normalTokens || 0) / totalTokens) * clamped)}%` }} 
                            className="h-full bg-blue-500 transition-all duration-300"
                            title={`Normal Input: ${normalTokens || 0} tokens`}
                        />
                        {/* Output Segment (Emerald) */}
                        <div 
                            style={{ width: `${Math.min(100, ((outputTokens || 0) / totalTokens) * clamped)}%` }} 
                            className="h-full bg-emerald-400 transition-all duration-300"
                            title={`Output: ${outputTokens || 0} tokens`}
                        />
                    </>
                ) : (
                    <div 
                        style={{ width: `${clamped}%` }} 
                        className="h-full bg-gradient-to-r from-blue-600 to-cyan-400 rounded-full transition-all duration-300"
                    />
                )}
            </div>

            {/* Token Breakdown Legend */}
            {hasDetailedTokens && (
                <div className="flex items-center justify-between text-[10px] font-mono text-text-tertiary pt-0.5">
                    <div className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 inline-block" />
                        <span>Cache: {formatK(cachedTokens || 0)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />
                        <span>Input: {formatK(normalTokens || 0)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                        <span>Out: {formatK(outputTokens || 0)}</span>
                    </div>
                </div>
            )}
        </div>
    );
};
