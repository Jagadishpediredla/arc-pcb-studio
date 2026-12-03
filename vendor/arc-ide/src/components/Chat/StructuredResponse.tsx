import React, { useMemo } from 'react';
import { StructuredResponseProps } from './structured/structuredTypes';
import { AlertBox, cleanAlertChildren, ALERT_TAG_REGEX } from './structured/AlertBox';
import { SummaryBox } from './structured/SummaryBox';
import { RichMarkdownViewer } from './structured/RichMarkdownViewer';
import { stripUpcomingTags } from '../../utils/upcomingSuggestions';

// Re-export for external consumers
export { AlertBox, cleanAlertChildren, ALERT_TAG_REGEX, SummaryBox };
export type { StructuredResponseProps };

export const StructuredResponse: React.FC<StructuredResponseProps> = React.memo(({
    content,
    isStreaming = false,
    onApplyCode,
    hideSummary = false,
}) => {
    const { cleanContent, summaryText } = useMemo(() => {
        const baseContent = stripUpcomingTags(content, isStreaming);
        const summaryMatch = baseContent.match(/<summary>([\s\S]*?)<\/summary>/i);
        if (summaryMatch) {
            return {
                cleanContent: baseContent.replace(/<summary>[\s\S]*?<\/summary>/gi, '').trim(),
                summaryText: summaryMatch[1].trim()
            };
        }

        // Fallback for [complete_task with summary: "..."]
        const legacyMatch = baseContent.match(/\[complete_task\s+with\s+summary:\s*["']([\s\S]*?)["']\]/i);
        if (legacyMatch) {
            return {
                cleanContent: baseContent.replace(/\[complete_task[\s\S]*?\]/gi, '').trim(),
                summaryText: legacyMatch[1].trim()
            };
        }

        return { cleanContent: baseContent, summaryText: null };
    }, [content, isStreaming]);

    return (
        <div className={`flex flex-col gap-0.5 font-sans transition-all duration-300 ${isStreaming ? 'streaming-reveal' : ''}`}>
            <div className={`prose dark:prose-invert prose-sm max-w-none select-text cursor-text
                        prose-code:text-accent-amber prose-code:bg-transparent prose-code:p-0 prose-code:rounded-none prose-code:font-sans prose-code:text-[12.5px] prose-code:font-medium prose-code:border-0 prose-code:whitespace-pre-wrap [overflow-wrap:anywhere]
                        prose-pre:bg-transparent prose-pre:border-none prose-pre:p-0 prose-pre:m-0 ${isStreaming ? 'streaming-reveal' : ''}`}>
                <RichMarkdownViewer content={cleanContent} isStreaming={isStreaming} onApplyCode={onApplyCode} />
            </div>

            {summaryText && !hideSummary && (
                <SummaryBox
                    key="extracted-summary"
                    section={{
                        id: 'extracted-summary',
                        title: 'Summary',
                        body: summaryText.split('\n'),
                        level: 2,
                        isSummary: true
                    }}
                    onApplyCode={onApplyCode}
                />
            )}
        </div>
    );
});

export default StructuredResponse;
