import React from 'react';
import ReactMarkdown from 'react-markdown';
import { Section } from './structuredTypes';
import { inlineMarkdownComponents } from './markdownComponents';
import { RichMarkdownViewer } from './RichMarkdownViewer';

export const SummaryBox: React.FC<{ section: Section; onApplyCode?: (code: string, language: string) => void }> = ({ section, onApplyCode }) => {
    const sectionMarkdown = section.body.join('\n').trim();

    return (
        <div className="relative mt-5 rounded-xl bg-card shadow-card border-0 overflow-hidden">
            <div className="relative px-4 pt-3.5 pb-4">
                {/* Header */}
                <div className="flex items-center gap-2 mb-3">
                    <div className="flex items-center justify-center w-5 h-5 rounded-md bg-elevated">
                        <span className="material-symbols-outlined text-[12px] text-text-secondary">info</span>
                    </div>
                    <span className="text-[10px] uppercase tracking-[0.2em] text-text-secondary font-bold">
                        <ReactMarkdown components={inlineMarkdownComponents}>{section.title}</ReactMarkdown>
                    </span>
                </div>

                {/* Content */}
                {sectionMarkdown && (
                    <div className="prose dark:prose-invert prose-sm max-w-none select-text cursor-text
                        prose-code:text-accent-amber prose-code:bg-transparent prose-code:p-0 prose-code:rounded-none prose-code:font-sans prose-code:text-[12.5px] prose-code:font-medium prose-code:border-0 prose-code:whitespace-pre-wrap [overflow-wrap:anywhere]
                        prose-pre:bg-transparent prose-pre:border-none prose-pre:p-0 prose-pre:m-0">
                        <RichMarkdownViewer content={sectionMarkdown} isStreaming={false} onApplyCode={onApplyCode} />
                    </div>
                )}
            </div>
        </div>
    );
};
