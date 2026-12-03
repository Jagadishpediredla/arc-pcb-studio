import React from 'react';
import { UpcomingSuggestionItem } from '../../../utils/upcomingSuggestions';

export interface UpcomingNextStepsProps {
    items: UpcomingSuggestionItem[];
    onSend: (prompt: string) => void;
    disabled?: boolean;
}

export const UpcomingNextSteps: React.FC<UpcomingNextStepsProps> = React.memo(({
    items,
    onSend,
    disabled = false,
}) => {
    if (!items || items.length === 0) return null;

    return (
        <div
            className="w-full max-w-[840px] mx-auto mt-3 mb-2 pt-3 border-t border-border-dim/60 animate-in fade-in duration-200"
            data-testid="upcoming-next-steps"
        >
            <div className="flex items-center gap-1.5 mb-2 px-0.5 select-none">
                <span className="material-symbols-outlined text-[13px] text-accent-amber">bolt</span>
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-secondary">
                    Next Build Steps
                </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {items.slice(0, 3).map((item, idx) => (
                    <div
                        key={`${idx}-${item.title}`}
                        className="group flex flex-col justify-between rounded-xl bg-card hover:bg-card-hover px-3 py-2.5 shadow-sm transition-all duration-150"
                        style={{ border: 'none' }}
                    >
                        <div className="flex flex-col gap-1 min-w-0">
                            <span className="text-[12px] font-semibold text-text-primary leading-snug line-clamp-2">
                                {item.title}
                            </span>
                            {item.benefit && (
                                <span className="text-[11px] text-text-secondary leading-snug line-clamp-2">
                                    {item.benefit}
                                </span>
                            )}
                        </div>

                        <div className="mt-2.5 flex justify-end">
                            <button
                                type="button"
                                disabled={disabled}
                                onClick={() => onSend(item.prompt || item.title)}
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-elevated hover:bg-primary hover:text-on-primary text-text-primary text-[11px] font-medium transition-colors border-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                style={{ border: 'none' }}
                                title={item.prompt || item.title}
                            >
                                <span>Send</span>
                                <span className="material-symbols-outlined text-[13px]">arrow_upward</span>
                            </button>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
});

UpcomingNextSteps.displayName = 'UpcomingNextSteps';
