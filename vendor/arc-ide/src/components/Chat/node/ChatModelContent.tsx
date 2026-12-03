import { MemoryMorphIcon } from '../../Common/MemoryMorphIcon';
import React from 'react';
import { ChatTurnErrorCard } from './ChatTurnErrorCard';
import { ChatMessage, AgentStep } from '../../../types';
import { StreamBuffer } from '../../../hooks/useTokenBuffer';
import { parseStreamedText } from '../../../utils/streamParser';
import { ThinkingProcess } from '../ThinkingProcess';
import { StructuredResponse, SummaryBox } from '../StructuredResponse';
import InlineToolGroup from '../InlineToolGroup';
import { isSubAgentStep } from '../tools/voiceStepUtils';
import { SubAgentExecutionCard } from '../tools/SubAgentExecutionCard';
import { groupMessagePartsIntoPasses } from './passGrouper';
import { EarlierPassesCollapsible } from './EarlierPassesCollapsible';

const normalizeForDedup = (s: string) => {
    return (s || '')
        .toLowerCase()
        .replace(/[*_#`~>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
};

export interface ChatModelContentProps {
    message: ChatMessage;
    streamBuffer?: StreamBuffer;
    streamedText: string;
    streamedParts: any[];
    content?: string;
    displayThought?: string;
    streamingSegments: any[];
    segments: any[];
    onApplyCode?: (code: string, language: string) => void;
    onContinue?: () => void;
    onRetry?: () => void;
}

export const ChatModelContent: React.FC<ChatModelContentProps> = React.memo(({
    message,
    streamBuffer,
    streamedText,
    streamedParts,
    content,
    displayThought,
    streamingSegments,
    segments,
    onApplyCode,
    onContinue,
    onRetry,
}) => {


    const isModel = message.role === 'model';
    const hasParts = message.parts && message.parts.length > 0;
    const hasTextOrThoughtInParts = hasParts && message.parts!.some(p => p.type === 'text' || p.type === 'thought');
    const isCurrentlyStreamingLocalText = message.isStreaming && !!streamBuffer && streamedText.length > 0;
    const isDone = !message.isStreaming;

    // ── Step 1: Collect ALL thought content from every part into ONE block ──
    let consolidatedThought = '';
    if (hasParts) {
        message.parts!.forEach((part: any) => {
            if (part.type === 'thought') {
                const clean = (part.content || '')
                    .split('\n')
                    .map((l: string) => l.trim() === '|' ? '' : l)
                    .join('\n')
                    .trim();
                if (clean) consolidatedThought += (consolidatedThought ? '\n\n' : '') + clean;
            }
            if (part.type === 'text') {
                const parsed = parseStreamedText(part.content || '');
                parsed.segments.forEach((seg: any) => {
                    if (seg.type === 'thought') {
                        const clean = (seg.content || '')
                            .split('\n')
                            .map((l: string) => l.trim() === '|' ? '' : l)
                            .join('\n')
                            .trim();
                        if (clean) consolidatedThought += (consolidatedThought ? '\n\n' : '') + clean;
                    }
                });
            }
        });
    }

    if (message.isStreaming && displayThought) {
        const streamClean = displayThought
            .split('\n')
            .map((l: string) => l.trim() === '|' ? '' : l)
            .join('\n')
            .trim();
        if (streamClean && !consolidatedThought) consolidatedThought = streamClean;
    }

    // Collect all thoughts across parts and stream for bulletproof deduplication
    const allCleanThoughts: string[] = [];
    if (displayThought) allCleanThoughts.push(normalizeForDedup(displayThought));
    if (consolidatedThought) allCleanThoughts.push(normalizeForDedup(consolidatedThought));
    if (hasParts) {
        message.parts!.forEach((part: any) => {
            if (part.type === 'thought' && part.content) {
                allCleanThoughts.push(normalizeForDedup(part.content));
            }
        });
    }

    const isDuplicateOfThought = (text: string) => {
        const clean = normalizeForDedup(text);
        if (!clean) return false;
        for (const th of allCleanThoughts) {
            if (!th) continue;
            if (th === clean || th.includes(clean) || clean.includes(th) || th.startsWith(clean) || clean.startsWith(th)) {
                return true;
            }
            if (clean.length > 30 && th.length > 30) {
                const prefix = clean.slice(0, 35);
                if (th.includes(prefix)) return true;
            }
        }
        return false;
    };

    // ── Interleaved Chronological Stream Rendering ──
    // Every element (thoughts, tools, text responses, phases, and interrupts)
    // renders strictly in the exact chronological order received from the cloud.
    // - Unified tools card stays OUTSIDE at top.
    // - Earlier steps (1 to n-1) are collapsed into a clean collapsible section.
    // - Latest step (step n) thinking and response remain directly visible.
    const renderedItems: React.ReactNode[] = [];
    const seenKeys = new Set<string>();
    const getUniqueKey = (baseKey: string) => {
        let key = baseKey;
        let counter = 1;
        while (seenKeys.has(key)) {
            key = `${baseKey}-${counter++}`;
        }
        seenKeys.add(key);
        return key;
    };

    if (hasParts) {
        const sortedParts = [...message.parts!].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

        // Consolidate all sub-agent steps across this turn into a single unified list
        const allTurnSubAgentSteps: AgentStep[] = [];
        sortedParts.forEach((part: any) => {
            if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                part.steps.forEach((s: AgentStep) => {
                    if (isSubAgentStep(s)) allTurnSubAgentSteps.push(s);
                });
            }
        });

        // Consolidate all regular tool steps across this turn into a single unified list
        const allTurnRegularSteps: AgentStep[] = [];
        const seenStepIds = new Set<string>();
        sortedParts.forEach((part: any) => {
            if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                part.steps.forEach((s: AgentStep) => {
                    if (!isSubAgentStep(s)) {
                        const stepId = s.id || `${s.tool}-${s.timestamp || ''}`;
                        if (!seenStepIds.has(stepId)) {
                            seenStepIds.add(stepId);
                            allTurnRegularSteps.push(s);
                        }
                    }
                });
            }
        });

        // 1. Tool card stays OUTSIDE at top
        if (allTurnSubAgentSteps.length > 0) {
            renderedItems.push(
                <div key={getUniqueKey("unified-subagent-card")} className="w-full my-1.5">
                    <SubAgentExecutionCard
                        steps={allTurnSubAgentSteps}
                        isStreaming={!isDone}
                    />
                </div>
            );
        }

        if (allTurnRegularSteps.length > 0) {
            renderedItems.push(
                <div key={getUniqueKey("unified-regular-tools-card")} className="w-full my-1.5">
                    <InlineToolGroup
                        steps={allTurnRegularSteps}
                        isStreaming={!isDone}
                    />
                </div>
            );
        }

        // 2. Group multi-step work into chronological passes
        // - Earlier passes (1 .. n-1) auto-collapse both during streaming and after completion
        // - Latest pass (pass n) stays cleanly visible outside
        const {
            earlierPasses,
            latestPass,
            shouldCollapseEarlier,
            interruptParts,
        } = groupMessagePartsIntoPasses({
            parts: message.parts!,
            isDone,
            isDuplicateOfThought,
        });

        if (shouldCollapseEarlier) {
            renderedItems.push(
                <EarlierPassesCollapsible
                    key={getUniqueKey("earlier-passes-collapsible")}
                    passes={earlierPasses}
                    onApplyCode={onApplyCode}
                />
            );
        } else {
            // Simple 1-tool-batch turn without earlier text: still surface any earlier thought cleanly
            earlierPasses.forEach((ep) => {
                ep.thoughts.forEach((th) => {
                    renderedItems.push(
                        <ThinkingProcess
                            key={getUniqueKey(th.key)}
                            text={th.text}
                            isStreaming={th.isStreaming}
                            finished={th.finished}
                            duration={th.duration > 0 ? th.duration : undefined}
                        />
                    );
                });
            });
        }

        // Preserve any mid-turn user steering interrupts visibly
        interruptParts.forEach((ip) => {
            renderedItems.push(
                <div key={getUniqueKey(ip.key)} className="w-full flex flex-col items-end my-2.5 animate-in fade-in slide-in-from-bottom-1 duration-200">
                    <div
                        className="relative ml-auto max-w-[85%] min-w-[80px] w-fit shadow-card border-0 rounded-2xl px-4 py-2.5 select-text cursor-text"
                        style={{ backgroundColor: '#251D13' }}
                    >
                        <div className="flex items-center gap-1.5 mb-1 select-none">
                            <span className="material-symbols-outlined text-[12px] text-[#F59E0B]">bolt</span>
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#F59E0B]">
                                Mid-turn
                            </span>
                        </div>
                        <div className="text-[13px] font-sans font-normal text-[#FEF3C7] leading-[1.6] whitespace-pre-wrap break-words">
                            {ip.content}
                        </div>
                    </div>
                </div>
            );
        });

        // 3. Render latest pass (pass n) directly outside
        if (latestPass) {
            latestPass.thoughts.forEach((th) => {
                renderedItems.push(
                    <ThinkingProcess
                        key={getUniqueKey(th.key)}
                        text={th.text}
                        isStreaming={th.isStreaming}
                        finished={th.finished}
                        duration={th.duration > 0 ? th.duration : undefined}
                    />
                );
            });
            latestPass.texts.forEach((tx) => {
                renderedItems.push(
                    <StructuredResponse
                        key={getUniqueKey(tx.key)}
                        content={tx.content}
                        isStreaming={tx.isStreaming}
                        onApplyCode={onApplyCode}
                        hideSummary={true}
                    />
                );
            });
        }

        // If message has parts (e.g. tool calls), but no text part inside parts,
        // render top-level content only if not a duplicate of thought
        if (!hasTextOrThoughtInParts && content && !isCurrentlyStreamingLocalText && !isDuplicateOfThought(content)) {
            renderedItems.push(
                <StructuredResponse
                    key={getUniqueKey("content-fallback-parts")}
                    content={content}
                    isStreaming={message.isStreaming}
                    onApplyCode={onApplyCode}
                    hideSummary={true}
                />
            );
        }
    }

    // ── Render streaming segments or legacy messages without message.parts ──
    if (isCurrentlyStreamingLocalText || !hasParts) {
        // Chronological order: Display thought first if available
        if (displayThought && !hasParts && !renderedItems.some(item => (item as any)?.key === 'thought-legacy')) {
            renderedItems.unshift(
                <ThinkingProcess
                    key={getUniqueKey("thought-legacy")}
                    text={displayThought}
                    isStreaming={message.isStreaming}
                    finished={!message.isStreaming}
                />
            );
        }

        // Tool execution steps for messages without message.parts
        if (message.steps && message.steps.length > 0 && !hasParts && !renderedItems.some(item => (item as any)?.key === 'message-steps-fallback')) {
            const subSteps = message.steps.filter(isSubAgentStep);
            const regularSteps = message.steps.filter((s: AgentStep) => !isSubAgentStep(s));

            if (subSteps.length > 0) {
                renderedItems.push(
                    <div key={getUniqueKey("message-subagent-fallback")} className="w-full my-1.5">
                        <SubAgentExecutionCard steps={subSteps} isStreaming={message.isStreaming} />
                    </div>
                );
            }

            if (regularSteps.length > 0) {
                renderedItems.push(
                    <div key={getUniqueKey("message-steps-fallback")} className="w-full my-1.5">
                        <InlineToolGroup steps={regularSteps} isStreaming={message.isStreaming} />
                    </div>
                );
            }
        }

        const rawSegments = isCurrentlyStreamingLocalText ? streamingSegments : segments;
        
        const mergedStreamingSegments: any[] = [];
        rawSegments.forEach((seg: any) => {
            const last = mergedStreamingSegments[mergedStreamingSegments.length - 1];
            if (last && last.type === seg.type && (seg.type === 'text' || seg.type === 'thought')) {
                last.content += seg.content;
                last.isFinished = seg.isFinished;
            } else {
                mergedStreamingSegments.push({ ...seg });
            }
        });

        const isLastSeg = (idx: number) => idx === mergedStreamingSegments.length - 1;

        if (mergedStreamingSegments.length > 0) {
            // Collect all tool calls from streaming segments if !hasParts
            const streamingToolSteps: AgentStep[] = [];
            if (!hasParts) {
                mergedStreamingSegments.forEach((seg: any) => {
                    if (seg.type === 'tool_call') {
                        const resultSeg = segments.find((s: any) => s.type === 'tool_result' && s.id === seg.id);
                        const stepTitle = seg.args?.title || seg.args?.toolAction || seg.args?.toolSummary || seg.name;
                        streamingToolSteps.push({
                            id: seg.id,
                            type: 'tool',
                            title: stepTitle,
                            tool: seg.name,
                            details: { 
                                args: seg.args,
                                result: resultSeg?.type === 'tool_result' ? resultSeg.result : undefined
                            },
                            status: resultSeg ? 'complete' : 'running',
                            timestamp: Date.now()
                        });
                    }
                });
            }
            let hasRenderedStreamingToolGroup = false;

            mergedStreamingSegments.forEach((seg: any, idx: number) => {
                if (seg.type === 'thought') return;

                if (seg.type === 'tool_call') {
                    if (hasParts || hasRenderedStreamingToolGroup) return;
                    hasRenderedStreamingToolGroup = true;
                    if (streamingToolSteps.length > 0) {
                        renderedItems.push(
                            <div key={getUniqueKey("seg-tools-consolidated")} className="w-full my-1.5">
                                <InlineToolGroup steps={streamingToolSteps} isStreaming={message.isStreaming} />
                            </div>
                        );
                    }
                    return;
                }

                if (seg.type === 'tool_result') return;

                if (seg.type === 'phase') {
                    // Active streaming phase is displayed in the single unified bottom StreamingActivityBar (no double tags)
                    if (message.isStreaming && isLastSeg(idx)) return;
                    renderedItems.push(
                        <div key={getUniqueKey(`seg-phase-${idx}`)} className="flex items-center gap-2 py-1 px-0.5 ml-0.5 select-none">
                            <div className="w-1 h-1 rounded-full bg-slate-500/45 shrink-0" />
                            <span className="text-[11px] font-medium text-text-secondary tracking-[0.01em]">
                                {seg.name}
                            </span>
                        </div>
                    );
                    return;
                }

                if (hasTextOrThoughtInParts) return;
                if (isDuplicateOfThought(seg.content)) return;

                renderedItems.push(
                    <StructuredResponse
                        key={getUniqueKey(`seg-text-${idx}`)}
                        content={seg.content}
                        isStreaming={message.isStreaming && isLastSeg(idx)}
                        onApplyCode={onApplyCode}
                        hideSummary={true}
                    />
                );
            });
        } else if (content && isModel && !isCurrentlyStreamingLocalText) {
            if (!hasTextOrThoughtInParts && !isDuplicateOfThought(content)) {
                renderedItems.push(
                    <StructuredResponse
                        key={getUniqueKey("content-fallback")}
                        content={content}
                        isStreaming={message.isStreaming}
                        onApplyCode={onApplyCode}
                        hideSummary={true}
                    />
                );
            }
        }
    }

    return (
        <>
            <div className="flex flex-col gap-2">
                {renderedItems}

                {/* [VERBAL SUMMARY] Extracted from message text */}
                {(() => {
                    const summaryMatch = message.text?.match(/<summary>([\s\S]*?)<\/summary>/i);
                    if (!summaryMatch) return null;
                    const summaryText = summaryMatch[1].trim();
                    if (!summaryText) return null;
                    
                    return (
                        <SummaryBox
                            key="final-verbal-summary"
                            section={{
                                id: 'final-verbal-summary',
                                title: 'Summary',
                                body: summaryText.split('\n'),
                                level: 2,
                                isSummary: true
                            }}
                            onApplyCode={onApplyCode}
                        />
                    );
                })()}
            </div>
            {message.isError && (
                <ChatTurnErrorCard
                    errorText={message.errorMessage || message.text || ''}
                    onContinue={onContinue}
                    onRetry={onRetry}
                />
            )}
        </>
    );
});
