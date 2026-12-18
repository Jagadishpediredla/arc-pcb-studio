import React from 'react';
import { openSettingsCreditsTab } from '../../../utils/creditsFormatter';

export interface ChatTurnErrorCardProps {
    errorText: string;
    onContinue?: () => void;
    onRetry?: () => void;
}

export const ChatTurnErrorCard: React.FC<ChatTurnErrorCardProps> = ({
    errorText,
    onContinue,
    onRetry,
}) => {
    const rawErrText = errorText.replace(/^Request failed:\s*/i, '').trim() || 'Connection failed';
    const errLower = rawErrText.toLowerCase();
    const isCreditExhaustedErr =
        errLower.includes('insufficient_credits') ||
        errLower.includes('out of credits') ||
        errLower.includes('subscription_expired') ||
        errLower.includes('subscription_cancelled') ||
        errLower.includes('plan has expired') ||
        errLower.includes('plan was cancelled') ||
        errLower.includes('upgrade your plan') ||
        errLower.includes('(402)');
    const isFiveHourLimitErr =
        errLower.includes('five_hour_limit') ||
        errLower.includes('5-hour usage limit') ||
        errLower.includes('window_limit_exceeded');

    const iconName = isCreditExhaustedErr
        ? 'toll'
        : isFiveHourLimitErr || errLower.includes('timeout')
        ? 'schedule'
        : errLower.includes('rate limit')
        ? 'bolt'
        : errLower.includes('context')
        ? 'layers_clear'
        : 'wifi_off';

    return (
        <div className="mt-3 p-3.5 rounded-xl bg-card border-0 shadow-card flex items-center justify-between gap-3 text-xs select-none">
            <div className="flex items-start gap-2.5 min-w-0">
                <span className={`material-symbols-outlined text-[16px] shrink-0 mt-0.5 ${isCreditExhaustedErr || isFiveHourLimitErr ? 'text-accent-amber' : 'text-rose-400'}`}>
                    {iconName}
                </span>
                <span className="text-text-primary font-medium leading-snug break-words">
                    {rawErrText}
                </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
                {isCreditExhaustedErr ? (
                    <button
                        type="button"
                        onClick={() => openSettingsCreditsTab()}
                        className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-semibold transition-all text-xs tracking-wide border-0 shadow-card flex items-center gap-1.5 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[14px]">upgrade</span>
                        <span>Upgrade</span>
                    </button>
                ) : isFiveHourLimitErr ? (
                    <button
                        type="button"
                        onClick={() => openSettingsCreditsTab()}
                        className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-semibold transition-all text-xs tracking-wide border-0 shadow-card cursor-pointer"
                    >
                        View Usage
                    </button>
                ) : (
                    <>
                        {onContinue && (
                            <button
                                type="button"
                                onClick={onContinue}
                                className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-semibold transition-all text-xs tracking-wide border-0 cursor-pointer"
                            >
                                Continue
                            </button>
                        )}
                        {onRetry && (
                            <button
                                type="button"
                                onClick={onRetry}
                                className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-semibold transition-all text-xs tracking-wide border-0 cursor-pointer"
                            >
                                Retry
                            </button>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};
