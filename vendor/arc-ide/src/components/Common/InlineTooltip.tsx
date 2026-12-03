import React from 'react';
import {
    TooltipProvider,
    Tooltip,
    TooltipTrigger,
    TooltipContent,
} from '../ui/tooltip';

/**
 * A minimalist, modern tooltip component standardized on the ARC Design System.
 * Uses Radix React Portals & collision math to guarantee zero clipping and zero overlapping.
 */
export const InlineTooltip: React.FC<{
    label: string;
    children: React.ReactNode;
    align?: 'left' | 'right' | 'center';
    side?: 'top' | 'bottom' | 'left' | 'right';
    className?: string;
    disabled?: boolean;
}> = ({ label, children, align = 'center', side = 'top', className, disabled = false }) => {
    if (disabled || !label) {
        return (
            <div className={className || 'relative group h-full flex items-center justify-center shrink-0'}>
                {children}
            </div>
        );
    }

    const radixAlign = align === 'left' ? 'start' : align === 'right' ? 'end' : 'center';

    return (
        <TooltipProvider delayDuration={150}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <div className={className || 'relative group h-full flex items-center justify-center shrink-0'}>
                        {children}
                    </div>
                </TooltipTrigger>
                <TooltipContent side={side} align={radixAlign}>
                    {label}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
};
