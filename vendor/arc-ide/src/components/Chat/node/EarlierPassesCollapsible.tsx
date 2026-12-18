import React from 'react';
import { TurnPass } from './passGrouper';
import { ThinkingProcess } from '../ThinkingProcess';
import { StructuredResponse } from '../StructuredResponse';
import { getStepDisplayInfo } from '../ToolIcons';

export interface EarlierPassesCollapsibleProps {
    passes: TurnPass[];
    onApplyCode?: (code: string, language: string) => void;
}

export const EarlierPassesCollapsible: React.FC<EarlierPassesCollapsibleProps> = ({
    passes,
    onApplyCode,
}) => {
    const [isExpanded, setIsExpanded] = React.useState(false);

    if (!passes || passes.length === 0) return null;

    const passCount = passes.length;
    const totalToolCount = passes.reduce((sum, p) => sum + p.tools.length, 0);
    const stepLabel = passCount === 1 ? '1 previous step' : `${passCount} previous steps`;

    return (
        <div className="w-full my-0.5 pl-0.5 border-0" style={{ border: 'none' }}>
            <button
                type="button"
                onClick={() => setIsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1.5 py-1 px-0 bg-transparent hover:opacity-90 text-text-secondary hover:text-text-primary transition-colors text-[12px] font-medium border-0 cursor-pointer select-none"
                style={{ border: 'none' }}
                aria-expanded={isExpanded}
            >
                <span>{stepLabel}</span>
                {totalToolCount > 0 && (
                    <>
                        <span className="text-text-muted/60 text-[10px]" aria-hidden="true">·</span>
                        <span className="text-text-muted text-[11.5px] font-normal">
                            {totalToolCount} {totalToolCount === 1 ? 'tool' : 'tools'}
                        </span>
                    </>
                )}
                <span
                    className="material-symbols-outlined text-[15px] text-text-muted transition-transform duration-200"
                    style={{ transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}
                >
                    expand_more
                </span>
            </button>

            {isExpanded && (
                <div
                    className="mt-1 pl-3 ml-1 flex flex-col gap-3 animate-in fade-in duration-150 border-0"
                    style={{ border: 'none' }}
                >
                    {passes.map((pass, pIdx) => {
                        const showPassHeading = passCount > 1;
                        return (
                            <div
                                key={`earlier-pass-${pass.passIndex}-${pIdx}`}
                                className="flex flex-col gap-1.5 border-0"
                                style={{ border: 'none' }}
                            >
                                {showPassHeading && (
                                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted select-none">
                                        <span className="w-1 h-1 rounded-full bg-slate-500/60 shrink-0" />
                                        <span>Step {pIdx + 1}</span>
                                    </div>
                                )}

                                {pass.thoughts.map((th) => (
                                    <ThinkingProcess
                                        key={th.key}
                                        text={th.text}
                                        isStreaming={false}
                                        finished={true}
                                        duration={th.duration > 0 ? th.duration : undefined}
                                    />
                                ))}

                                {pass.texts.map((tx) => (
                                    <div
                                        key={tx.key}
                                        className="text-text-secondary/90 [&_p]:text-[12.5px] [&_li]:text-[12.5px]"
                                    >
                                        <StructuredResponse
                                            content={tx.content}
                                            isStreaming={false}
                                            onApplyCode={onApplyCode}
                                            hideSummary={true}
                                        />
                                    </div>
                                ))}

                                {pass.tools.length > 0 && (
                                    <div className="flex flex-col gap-1 pt-0.5 border-0" style={{ border: 'none' }}>
                                        {pass.tools.map((tool, tIdx) => {
                                            const info = getStepDisplayInfo(tool, tIdx, pass.tools);
                                            const displayTitle = info.actionTitle || tool.title || tool.tool || 'tool';
                                            return (
                                                <div
                                                    key={tool.id || `pass-${pass.passNumber}-tool-${tIdx}`}
                                                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-card border-0 text-[12px] text-text-secondary select-none"
                                                    style={{ border: 'none' }}
                                                >
                                                    <span className="shrink-0 flex items-center">{info.icon}</span>
                                                    <span className="truncate font-medium text-text-primary/85">
                                                        {displayTitle}
                                                    </span>
                                                    {info.status === 'failed' && (
                                                        <span className="text-[11px] text-rose-400 shrink-0 ml-auto">
                                                            failed
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default EarlierPassesCollapsible;
