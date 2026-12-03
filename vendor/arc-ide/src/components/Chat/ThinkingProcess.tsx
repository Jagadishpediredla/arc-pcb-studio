/**
 * ThinkingProcess - AI reasoning stream display
 * Minimalist, monochromatic, and borderless version.
 * Auto-expands and auto-scrolls while thinking; auto-collapses when complete.
 */

import React, { useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface ThinkingProcessProps {
    text: string;
    isStreaming: boolean;
    finished: boolean;
    duration?: number;
}

export const ThinkingProcess: React.FC<ThinkingProcessProps> = ({
    text,
    isStreaming,
    finished,
    duration
}) => {
    // Automatically expanded while thinking; collapsed once finished
    const [isExpanded, setIsExpanded] = useState(isStreaming && !finished);
    const [manualOverride, setManualOverride] = useState(false);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    // Stable non-flickering inner auto-scroll while streaming reasoning
    const isInnerNearBottomRef = useRef<boolean>(true);
    const innerScrollRafRef = useRef<number | null>(null);
    useEffect(() => {
        return () => {
            if (innerScrollRafRef.current !== null) {
                cancelAnimationFrame(innerScrollRafRef.current);
                innerScrollRafRef.current = null;
            }
        };
    }, []);
    useEffect(() => {
        if (!isStreaming || !isExpanded || !isInnerNearBottomRef.current) return;
        if (innerScrollRafRef.current !== null) return;
        innerScrollRafRef.current = requestAnimationFrame(() => {
            innerScrollRafRef.current = null;
            const el = scrollContainerRef.current;
            if (!el || !isInnerNearBottomRef.current) return;
            el.scrollTop = el.scrollHeight;
        });
    }, [text, isStreaming, isExpanded]);

    // Auto-expand whenever thinking starts or new tokens stream in
    useEffect(() => {
        if (isStreaming && !finished && text.length > 0 && !manualOverride) {
            setIsExpanded(true);
        }
    }, [isStreaming, finished, text.length, manualOverride]);

    // Auto-collapse as soon as thinking finishes
    useEffect(() => {
        if (finished && !manualOverride) {
            setIsExpanded(false);
        }
    }, [finished, manualOverride]);

    // Reset manual override on new streaming run
    useEffect(() => {
        if (isStreaming && !finished) {
            setManualOverride(false);
        }
    }, [isStreaming, finished]);

    const handleToggle = () => {
        setManualOverride(true);
        setIsExpanded(prev => !prev);
    };

    if (!text || !text.trim()) return null;

    const cleanText = text.trim();

    let labelText = '';
    if (isStreaming && !finished) {
        labelText = 'Reasoning';
    } else if (duration && duration > 0) {
        if (duration >= 60) {
            const mins = Math.floor(duration / 60);
            const secs = duration % 60;
            labelText = secs > 0 ? `Thought · ${mins}m ${secs}s` : `Thought · ${mins}m`;
        } else {
            labelText = `Thought · ${duration}s`;
        }
    } else {
        labelText = 'Thought process';
    }

    return (
        <div className="mb-1 w-full pl-0.5 [overflow-anchor:none]">
            {/* Minimal Toggle Label */}
            <div className="flex items-center gap-2 group/thinking select-none">
                <button
                    onClick={handleToggle}
                    aria-expanded={isExpanded}
                    className="flex items-center gap-2 transition-opacity duration-150 py-0.5 hover:opacity-90 border-0 bg-transparent cursor-pointer"
                >
                    {/* Minimal calm orbital dots (zero neon, uses global CSS keyframes) */}
                    {isStreaming && !finished && (
                        <div className="flex gap-1 items-center mr-0.5" aria-hidden="true">
                            <span className="w-1 h-1 rounded-full bg-slate-300 arc-orbit-dot-1" />
                            <span className="w-1 h-1 rounded-full bg-slate-300 arc-orbit-dot-2" />
                            <span className="w-1 h-1 rounded-full bg-slate-300 arc-orbit-dot-3" />
                        </div>
                    )}

                    <span className={`text-[11px] font-medium tracking-[0.02em] transition-colors duration-200 ${isStreaming && !finished ? 'text-slate-300' : 'text-slate-500 group-hover/thinking:text-slate-300'}`}>
                        {labelText}
                    </span>
                    
                    <span
                        className={`material-symbols-outlined transition-transform duration-500 ${isExpanded ? 'rotate-180 text-primary/70' : 'text-slate-600'} text-[14px]`}
                    >
                        expand_more
                    </span>
                </button>
            </div>

            {isExpanded && (
            <div className="mt-1 overflow-hidden [overflow-anchor:none]">
                <div className="w-full py-0">
                    <div 
                        ref={scrollContainerRef}
                        onScroll={(e) => {
                            const el = e.currentTarget;
                            isInnerNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
                        }}
                        className="custom-scrollbar max-h-[220px] overflow-y-auto overscroll-contain [overflow-anchor:none] font-display text-[11px] leading-relaxed text-slate-400/70 italic border-none pl-3 ml-0.5 bg-card/40 rounded-lg p-2"
                        style={{ border: 'none' }}
                    >
                        {isStreaming && !finished ? (
                            <div className="whitespace-pre-wrap break-words">{cleanText}</div>
                        ) : <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                                p: ({ node, ...props }) => <p className="mb-1.5 break-words last:mb-0" {...props} />,
                                code: ({ node, ...props }) => {
                                    const match = /language-(w+)/.exec(props.className || '');
                                    return !match
                                        ? <code className="rounded bg-elevated px-1 py-[0.5px] text-text-secondary font-sans text-[10px]" {...props} />
                                        : <code className="block w-full overflow-x-auto rounded border-0 bg-card p-1.5 my-1.5 font-sans text-[10px] not-italic shadow-none text-text-secondary" {...props} />;
                                },
                                strong: ({ node, ...props }) => <strong className="font-bold text-[#A78BFA]" {...props} />,
                            }}
                        >
                            {cleanText}
                        </ReactMarkdown>}
                    </div>
                </div>
            </div>
            )}
        </div>
    );
};

export default ThinkingProcess;
