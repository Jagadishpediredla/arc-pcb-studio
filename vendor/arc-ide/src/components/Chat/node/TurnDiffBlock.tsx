import React, { useState, useMemo } from 'react';
import { TurnDiffBlockProps } from './ChatNodeTypes';
import { computeStructuredDiffSyncFallback } from '../../../services/rustComputeBridge';

export const TurnDiffBlock: React.FC<TurnDiffBlockProps> = React.memo(({ diff, hunks, defaultExpanded = false }) => {
    const [isExpanded, setIsExpanded] = useState(defaultExpanded);

    const handleWheel = React.useCallback((e: React.WheelEvent<HTMLDivElement>) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            const scrollContainer = e.currentTarget.closest('.chat-scroll-container, .overflow-y-auto') as HTMLElement | null;
            if (scrollContainer) {
                scrollContainer.scrollTop += e.deltaY;
            }
        }
    }, []);

    const rows = useMemo(() => {
        const cached = computeStructuredDiffSyncFallback(diff, hunks);
        return cached.rows;
    }, [diff, hunks]);

    if (rows.length === 0) return null;

    const maxLines = 16;
    const needsTruncation = rows.length > maxLines && !isExpanded;
    const displayedRows = needsTruncation
        ? [...rows.slice(0, 8), { kind: 'hdr' as const, text: `⋯ (${rows.length - 16} lines collapsed) ⋯` }, ...rows.slice(rows.length - 8)]
        : rows;

    return (
        <div onWheel={handleWheel} className="mt-1.5 rounded-lg bg-panel p-2 overflow-hidden border-none text-[11px] font-sans select-text">
            <div className="overflow-x-auto space-y-0.5">
                {displayedRows.map((row, idx) => (
                    <div
                        key={idx}
                        className={`px-1.5 py-0.5 rounded-sm whitespace-pre ${
                            row.kind === 'add'
                                ? 'bg-status-success-bg text-accent-emerald'
                                : row.kind === 'del'
                                ? 'bg-status-error-bg text-accent-rose'
                                : row.kind === 'hdr'
                                ? 'text-text-tertiary text-[10px]'
                                : 'text-text-secondary'
                        }`}
                    >
                        {row.text}
                    </div>
                ))}
            </div>
            {rows.length > maxLines && (
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        setIsExpanded((prev) => !prev);
                    }}
                    className="w-full mt-1.5 py-1 text-[10px] font-semibold text-text-secondary hover:text-text-primary bg-card hover:bg-card-hover rounded border-none cursor-pointer transition-colors"
                >
                    {isExpanded ? 'Collapse edits' : `Show all ${rows.length} lines`}
                </button>
            )}
        </div>
    );
});
