import React, { useLayoutEffect, useRef, useState } from 'react';
import { UpcomingSuggestionItem } from '../../../utils/upcomingSuggestions';

export interface UpcomingNextStepsProps {
    items: UpcomingSuggestionItem[];
    onSend: (prompt: string) => void;
    disabled?: boolean;
}

interface UpcomingStepCardProps {
    displayText: string;
    sendPrompt: string;
    disabled: boolean;
    onSend: (prompt: string) => void;
}

const UpcomingStepCard: React.FC<UpcomingStepCardProps> = React.memo(({
    displayText,
    sendPrompt,
    disabled,
    onSend,
}) => {
    const textRef = useRef<HTMLSpanElement | null>(null);
    const [isTruncated, setIsTruncated] = useState(false);

    useLayoutEffect(() => {
        const el = textRef.current;
        if (!el) return;

        const checkTruncation = () => {
            const clipped = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
            setIsTruncated((prev) => (prev === clipped ? prev : clipped));
        };

        checkTruncation();

        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(checkTruncation);
        observer.observe(el);
        return () => observer.disconnect();
    }, [displayText]);

    return (
        <button
            type="button"
            disabled={disabled}
            onClick={() => onSend(sendPrompt)}
            data-tooltip={isTruncated ? displayText : undefined}
            aria-label={`Send suggestion: ${displayText}`}
            className="group flex items-center justify-between gap-2.5 text-left rounded-xl bg-card hover:bg-card-hover px-3 py-2 min-h-[44px] shadow-sm transition-colors duration-150 border-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ border: 'none' }}
        >
            <span
                ref={textRef}
                className="flex-1 min-w-0 text-[12px] font-normal text-text-primary leading-snug line-clamp-2"
            >
                {displayText}
            </span>
            <span
                className="w-[28px] h-[28px] shrink-0 rounded-full flex items-center justify-center text-text-secondary group-hover:text-text-primary group-hover:bg-bg-hover transition-colors"
                aria-hidden="true"
            >
                <span className="material-symbols-outlined text-[16px] pl-[1px] group-hover:scale-110 transition-transform">
                    send
                </span>
            </span>
        </button>
    );
});

UpcomingStepCard.displayName = 'UpcomingStepCard';

export const UpcomingNextSteps: React.FC<UpcomingNextStepsProps> = React.memo(({
    items,
    onSend,
    disabled = false,
}) => {
    if (!items || items.length === 0) return null;

    return (
        <div
            className="w-full max-w-[840px] mx-auto mt-2.5 mb-1.5 pt-1.5 animate-in fade-in duration-200"
            data-testid="upcoming-next-steps"
        >
            <div className="flex items-center gap-1.5 mb-1.5 px-0.5 select-none">
                <span className="material-symbols-outlined text-[13px] text-accent-amber">bolt</span>
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-secondary">
                    Next Build Steps
                </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {items.slice(0, 3).map((item, idx) => {
                    const displayText = item.text || item.title || item.prompt;
                    const sendPrompt = item.prompt || displayText;
                    return (
                        <UpcomingStepCard
                            key={`${idx}-${displayText}`}
                            displayText={displayText}
                            sendPrompt={sendPrompt}
                            disabled={disabled}
                            onSend={onSend}
                        />
                    );
                })}
            </div>
        </div>
    );
});

UpcomingNextSteps.displayName = 'UpcomingNextSteps';
