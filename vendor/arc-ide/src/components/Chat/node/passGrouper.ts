import { AgentStep, MessagePart } from '../../../types';
import { parseStreamedText } from '../../../utils/streamParser';
import { isSubAgentStep, isVoiceResponseStep } from '../tools/voiceStepUtils';

export interface PassThoughtItem {
    key: string;
    text: string;
    duration: number;
    isStreaming: boolean;
    finished: boolean;
}

export interface PassTextItem {
    key: string;
    content: string;
    isStreaming: boolean;
}

export interface TurnPass {
    passNumber: number;
    passIndex: number;
    thoughts: PassThoughtItem[];
    texts: PassTextItem[];
    tools: AgentStep[];
}

export interface GroupedTurnPasses {
    passes: TurnPass[];
    earlierPasses: TurnPass[];
    latestPass: TurnPass | null;
    shouldCollapseEarlier: boolean;
    interruptParts: Array<Extract<MessagePart, { type: 'interrupt' }> & { key: string }>;
}

interface GroupTurnPassesOptions {
    parts: MessagePart[];
    isDone: boolean;
    isDuplicateOfThought: (text: string) => boolean;
}

function appendThought(
    bucket: PassThoughtItem[],
    item: { key: string; text: string; duration: number; isStreaming: boolean; finished: boolean }
) {
    const clean = item.text.trim();
    if (!clean) return;
    const prev = bucket[bucket.length - 1];
    if (prev) {
        if (prev.text.trim() !== clean) {
            prev.text = `${prev.text.trim()}\n\n${clean}`;
        }
        prev.duration += item.duration;
        prev.isStreaming = prev.isStreaming || item.isStreaming;
        prev.finished = prev.finished && item.finished;
        return;
    }
    bucket.push({ ...item, text: clean });
}

function collectRegularSteps(parts: MessagePart[]): AgentStep[] {
    const steps: AgentStep[] = [];
    const seenIds = new Set<string>();
    for (const part of parts) {
        if (part.type !== 'tool_group' || !Array.isArray(part.steps)) continue;
        for (const s of part.steps) {
            if (isSubAgentStep(s) || isVoiceResponseStep(s)) continue;
            const stepId = s.id || `${s.tool}-${s.timestamp || ''}`;
            if (!seenIds.has(stepId)) {
                seenIds.add(stepId);
                steps.push(s);
            }
        }
    }
    return steps;
}

export function groupMessagePartsIntoPasses({
    parts,
    isDone,
    isDuplicateOfThought,
}: GroupTurnPassesOptions): GroupedTurnPasses {
    if (!Array.isArray(parts) || parts.length === 0) {
        return {
            passes: [],
            earlierPasses: [],
            latestPass: null,
            shouldCollapseEarlier: false,
            interruptParts: [],
        };
    }

    const sortedParts = [...parts]
        .map((part, idx) => ({ part, idx }))
        .sort((a, b) => (a.part.order ?? a.idx) - (b.part.order ?? b.idx) || a.idx - b.idx)
        .map((x) => x.part);

    const regularSteps = collectRegularSteps(sortedParts);
    const interruptParts: Array<Extract<MessagePart, { type: 'interrupt' }> & { key: string }> = [];
    const seenKeys = new Set<string>();
    const nextKey = (base: string) => {
        let candidate = base;
        let n = 1;
        while (seenKeys.has(candidate)) {
            candidate = `${base}-${n++}`;
        }
        seenKeys.add(candidate);
        return candidate;
    };

    const hasExplicitPassIndex =
        sortedParts.some((p) => p.type !== 'tool_group' && typeof (p as any).passIndex === 'number') ||
        regularSteps.some((s) => typeof s.passIndex === 'number');

    let passes: TurnPass[] = [];

    if (hasExplicitPassIndex) {
        const passMap = new Map<number, TurnPass>();
        const ensurePass = (passIdx: number): TurnPass => {
            let p = passMap.get(passIdx);
            if (!p) {
                p = {
                    passNumber: passIdx + 1,
                    passIndex: passIdx,
                    thoughts: [],
                    texts: [],
                    tools: [],
                };
                passMap.set(passIdx, p);
            }
            return p;
        };

        for (const step of regularSteps) {
            const pIdx = typeof step.passIndex === 'number' ? step.passIndex : 0;
            ensurePass(pIdx).tools.push(step);
        }

        sortedParts.forEach((part, i) => {
            if (part.type === 'tool_group' || part.type === 'phase') return;
            if (part.type === 'interrupt') {
                interruptParts.push({
                    ...part,
                    key: nextKey((part as any).id || `interrupt-${i}-${part.order ?? i}`),
                });
                return;
            }

            const pIdx = typeof (part as any).passIndex === 'number' ? (part as any).passIndex : 0;
            const pass = ensurePass(pIdx);
            const isLastPart = i === sortedParts.length - 1;

            if (part.type === 'thought') {
                appendThought(pass.thoughts, {
                    key: nextKey(`thought-${pIdx}-${i}-${part.order ?? i}`),
                    text: part.content || '',
                    duration: typeof part.duration === 'number' ? part.duration : 0,
                    isStreaming: !isDone && isLastPart,
                    finished: isDone || !isLastPart,
                });
            } else if (part.type === 'text') {
                const parsed = parseStreamedText(part.content || '');
                const merged: any[] = [];
                parsed.segments.forEach((seg: any) => {
                    const last = merged[merged.length - 1];
                    if (last && last.type === seg.type && (seg.type === 'text' || seg.type === 'thought')) {
                        last.content += seg.content;
                        last.isFinished = seg.isFinished;
                    } else {
                        merged.push({ ...seg });
                    }
                });

                merged.forEach((seg: any, segIdx: number) => {
                    const elKey = nextKey(`content-${pIdx}-${i}-${part.order ?? i}-${segIdx}`);
                    if (seg.type === 'thought') {
                        appendThought(pass.thoughts, {
                            key: elKey,
                            text: seg.content || '',
                            duration: 0,
                            isStreaming: !isDone && !seg.isFinished && isLastPart,
                            finished: isDone || Boolean(seg.isFinished) || !isLastPart,
                        });
                    } else if (seg.type === 'text') {
                        if (!seg.content || !seg.content.trim() || isDuplicateOfThought(seg.content)) return;
                        pass.texts.push({
                            key: elKey,
                            content: seg.content,
                            isStreaming: !isDone && !seg.isFinished && isLastPart,
                        });
                    }
                });
            }
        });

        passes = Array.from(passMap.values())
            .filter((p) => p.thoughts.length > 0 || p.texts.length > 0 || p.tools.length > 0)
            .sort((a, b) => a.passIndex - b.passIndex);
    } else {
        // Legacy fallback for saved sessions created before passIndex existed
        const toolGroups = sortedParts.filter((p) => p.type === 'tool_group');
        const hasMultipleToolGroups = toolGroups.length > 1;
        let current: TurnPass | null = null;
        let nextPassIdx = 0;

        const flushCurrent = () => {
            if (current && (current.thoughts.length > 0 || current.texts.length > 0 || current.tools.length > 0)) {
                passes.push(current);
            }
            current = null;
        };

        const ensureCurrent = (): TurnPass => {
            if (!current) {
                current = {
                    passNumber: nextPassIdx + 1,
                    passIndex: nextPassIdx,
                    thoughts: [],
                    texts: [],
                    tools: [],
                };
                nextPassIdx += 1;
            }
            return current;
        };

        sortedParts.forEach((part, i) => {
            if (part.type === 'phase') return;
            if (part.type === 'interrupt') {
                interruptParts.push({
                    ...part,
                    key: nextKey((part as any).id || `interrupt-${i}-${part.order ?? i}`),
                });
                return;
            }
            if (part.type === 'tool_group') {
                if (hasMultipleToolGroups && Array.isArray(part.steps)) {
                    const p = ensureCurrent();
                    part.steps.forEach((s) => {
                        if (!isSubAgentStep(s) && !isVoiceResponseStep(s)) p.tools.push(s);
                    });
                    flushCurrent();
                }
                return;
            }

            const isLastPart = i === sortedParts.length - 1;
            if (part.type === 'thought') {
                if (current && current.texts.length > 0) {
                    flushCurrent();
                }
                appendThought(ensureCurrent().thoughts, {
                    key: nextKey(`legacy-thought-${i}`),
                    text: part.content || '',
                    duration: typeof part.duration === 'number' ? part.duration : 0,
                    isStreaming: !isDone && isLastPart,
                    finished: isDone || !isLastPart,
                });
            } else if (part.type === 'text') {
                if (current && current.texts.length > 0) {
                    flushCurrent();
                }
                const p = ensureCurrent();
                const parsed = parseStreamedText(part.content || '');
                parsed.segments.forEach((seg: any, segIdx: number) => {
                    const elKey = nextKey(`legacy-content-${i}-${segIdx}`);
                    if (seg.type === 'thought') {
                        appendThought(p.thoughts, {
                            key: elKey,
                            text: seg.content || '',
                            duration: 0,
                            isStreaming: !isDone && !seg.isFinished && isLastPart,
                            finished: isDone || Boolean(seg.isFinished) || !isLastPart,
                        });
                    } else if (seg.type === 'text') {
                        if (!seg.content || !seg.content.trim() || isDuplicateOfThought(seg.content)) return;
                        p.texts.push({
                            key: elKey,
                            content: seg.content,
                            isStreaming: !isDone && !seg.isFinished && isLastPart,
                        });
                    }
                });
            }
        });

        flushCurrent();
    }

    // Normalize pass numbering and streaming flags
    passes.forEach((pass, idx) => {
        pass.passNumber = idx + 1;
        const isLastPass = idx === passes.length - 1;
        const hasRunningToolInPass = pass.tools.some((t) => t.status === 'running' || t.status === 'pending');

        if (!isLastPass || isDone) {
            pass.thoughts.forEach((th) => {
                th.isStreaming = false;
                th.finished = true;
            });
            pass.texts.forEach((tx) => {
                tx.isStreaming = false;
            });
        } else {
            // Latest active pass while streaming
            const hasVisibleText = pass.texts.length > 0;
            pass.thoughts.forEach((th, thIdx) => {
                const isActiveThought = !hasVisibleText && !hasRunningToolInPass && thIdx === pass.thoughts.length - 1;
                th.isStreaming = isActiveThought;
                th.finished = !isActiveThought;
            });
            pass.texts.forEach((tx, txIdx) => {
                tx.isStreaming = txIdx === pass.texts.length - 1;
            });
        }
    });

    const earlierPasses = passes.length > 1 ? passes.slice(0, -1) : [];
    const latestPass = passes.length > 0 ? passes[passes.length - 1] : null;
    const shouldCollapseEarlier =
        earlierPasses.length > 0 &&
        (earlierPasses.some((p) => p.texts.length > 0) || earlierPasses.length >= 2);

    return {
        passes,
        earlierPasses,
        latestPass,
        shouldCollapseEarlier,
        interruptParts,
    };
}
