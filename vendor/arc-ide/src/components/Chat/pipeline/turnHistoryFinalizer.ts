import { ChatMessage, MessagePart } from '../../../types';
import { parseStreamedText } from '../../../utils/streamParser';
import { ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { chatSessionCache } from '../../../store/chatSessionCache';
import { recordTurnUsage } from '../../../services/tokenUsageStore';
import { isVoiceResponseStep } from '../tools/voiceStepUtils';

export interface FinalizeLocalHistoryOptions {
    currentHistory: ChatMessage[];
    streamingMsgId: string;
    finalText: string;
    streamResult?: any;
    isError?: boolean;
    errorText?: string;
    isStopped?: boolean;
    messageParts: MessagePart[];
    usageParsed?: any;
    selectedModel?: string;
    effectiveTurnSessionId?: string;
    setLiveTurnUsage: React.Dispatch<React.SetStateAction<{ normal_input: number; cached_input: number; output_tokens: number } | null>>;
    turnStartTime?: number;
}

export function finalizeLocalHistory({
    currentHistory,
    streamingMsgId,
    finalText,
    streamResult,
    isError = false,
    errorText,
    isStopped = false,
    messageParts,
    usageParsed,
    selectedModel,
    effectiveTurnSessionId,
    setLiveTurnUsage,
    turnStartTime,
}: FinalizeLocalHistoryOptions): ChatMessage[] {
    return ensureSequentialHistory(currentHistory.map(msg => {
        if (msg.id !== streamingMsgId) return msg;

        const parsedFinal = parseStreamedText(finalText.replace(/\[\[COMPLETE_TASK:[\s\S]*?\]\]/g, ''));
        let visibleText = parsedFinal.content.trim();
        const finalThought = parsedFinal.thought.trim();

        if (isError && errorText) {
            if (!visibleText) {
                visibleText = `Request failed: ${errorText}`;
            }
        }

        let finalizedParts: MessagePart[] = [...messageParts]
            .filter(part => part.type !== 'phase')
            .map(part => {
                if (part.type !== 'tool_group') return part;
                return {
                    ...part,
                    steps: part.steps.map(s => (s.status === 'running' || !s.status) ? { ...s, status: 'complete' as const } : s),
                };
            });

        // Consolidate non-voice tool_group parts so all tools in the turn live in a single unified group
        let primaryNonVoiceToolGroup: (MessagePart & { type: 'tool_group'; steps: any[] }) | null = null;
        const consolidatedParts: MessagePart[] = [];
        for (const part of finalizedParts) {
            if (part.type === 'tool_group') {
                const isVoice = Array.isArray(part.steps) && part.steps.length > 0 && part.steps.every(s => isVoiceResponseStep(s));
                if (isVoice) {
                    consolidatedParts.push(part);
                } else if (!primaryNonVoiceToolGroup) {
                    primaryNonVoiceToolGroup = { ...part, steps: [...(part.steps || [])] };
                    consolidatedParts.push(primaryNonVoiceToolGroup);
                } else {
                    const existingIds = new Set(primaryNonVoiceToolGroup.steps.map(s => s.id));
                    (part.steps || []).forEach(s => {
                        if (!s.id || !existingIds.has(s.id)) {
                            primaryNonVoiceToolGroup!.steps.push(s);
                            if (s.id) existingIds.add(s.id);
                        }
                    });
                }
            } else {
                consolidatedParts.push(part);
            }
        }
        finalizedParts = consolidatedParts;

        // Only push interrupt parts that aren't already in finalizedParts
        const currentInterruptIds = new Set(finalizedParts.filter(p => p.type === 'interrupt').map(p => (p as any).id || p.content));
        const preservedInterruptParts = (msg.parts || []).filter(part => part.type === 'interrupt' && !currentInterruptIds.has((part as any).id || part.content));
        finalizedParts.push(...preservedInterruptParts);

        const textParts = finalizedParts.filter(part => part.type === 'text');
        const rawFinalText = finalText.replace(/\[\[COMPLETE_TASK:[\s\S]*?\]\]/g, '').trim();

        const maxOrder = finalizedParts.reduce((max, p) => Math.max(max, p.order ?? 0), -1);
        const maxPassFromParts = finalizedParts.reduce((max, p) => {
            if (p.type === 'tool_group' && Array.isArray(p.steps)) {
                const stepMax = p.steps.reduce((sm, s: any) => Math.max(sm, typeof s?.passIndex === 'number' ? s.passIndex : -1), -1);
                return Math.max(max, stepMax);
            }
            return Math.max(max, typeof (p as any).passIndex === 'number' ? (p as any).passIndex : -1);
        }, -1);

        if (textParts.length === 0 && rawFinalText) {
            const hasTools = finalizedParts.some(p => p.type === 'tool_group' && Array.isArray(p.steps) && p.steps.length > 0);
            const fallbackPass = maxPassFromParts >= 0 ? (hasTools ? maxPassFromParts + 1 : maxPassFromParts) : 0;
            finalizedParts.push({
                type: 'text',
                content: rawFinalText,
                order: maxOrder + 1,
                passIndex: fallbackPass,
            });
        }

        const usageData = (() => {
            const job = streamResult?.job_usage;
            const meta = streamResult?.usageMetadata;
            const u = (streamResult as any)?.usage;

            const cachedVal = (streamResult as any)?.cached_input 
                ?? u?.cached_input 
                ?? u?.cached_tokens 
                ?? job?.cached_tokens 
                ?? (job as any)?.cached_input 
                ?? meta?.cachedTokenCount 
                ?? usageParsed?.cached_input 
                ?? 0;

            const promptVal = (streamResult as any)?.prompt_tokens 
                ?? (streamResult as any)?.normal_input 
                ?? u?.prompt_tokens 
                ?? u?.normal_input 
                ?? job?.prompt_tokens 
                ?? (job as any)?.normal_input 
                ?? meta?.promptTokenCount 
                ?? usageParsed?.normal_input 
                ?? usageParsed?.promptTokens 
                ?? 0;

            const normalVal = Math.max(0, promptVal - cachedVal) || promptVal;

            const outputVal = (streamResult as any)?.output_tokens 
                ?? (streamResult as any)?.completion_tokens 
                ?? u?.output_tokens 
                ?? u?.completion_tokens 
                ?? job?.completion_tokens 
                ?? (job as any)?.output_tokens 
                ?? meta?.candidatesTokenCount 
                ?? usageParsed?.output_tokens 
                ?? usageParsed?.completionTokens 
                ?? 0;

            const totalVal = (normalVal + cachedVal + outputVal) 
                || ((streamResult as any)?.total_tokens 
                ?? u?.total_tokens 
                ?? job?.total_tokens 
                ?? meta?.totalTokenCount 
                ?? usageParsed?.totalTokens 
                ?? (promptVal + outputVal));

            const modelVal = job?.model ?? usageParsed?.model ?? selectedModel;
            const providerVal = job?.provider ?? usageParsed?.provider ?? 'openrouter';

            if (totalVal > 0) {
                if (effectiveTurnSessionId) {
                    chatSessionCache.setSessionUsage(effectiveTurnSessionId, {
                        normal_input: normalVal,
                        cached_input: cachedVal,
                        output_tokens: outputVal,
                        total_tokens: totalVal
                    });
                }
                setLiveTurnUsage({
                    normal_input: normalVal,
                    cached_input: cachedVal,
                    output_tokens: outputVal
                });
                recordTurnUsage(modelVal, cachedVal, normalVal, outputVal);
            }

            return {
                promptTokens: promptVal,
                completionTokens: outputVal,
                totalTokens: totalVal,
                cachedTokens: cachedVal,
                normal_input: normalVal,
                cached_input: cachedVal,
                output_tokens: outputVal,
                provider: providerVal,
                model: modelVal,
            };
        })();

        if (!visibleText) {
            const partsText = finalizedParts
                .filter((p): p is Extract<MessagePart, { content: string }> => 'content' in p && p.type === 'text')
                .map(p => p.content.trim())
                .filter(Boolean)
                .join('\n\n');
            if (partsText) {
                visibleText = partsText;
            } else if (msg.text) {
                visibleText = msg.text;
            }
        }

        const effectiveThought = finalThought || msg.thought || (() => {
            const partThoughts = finalizedParts
                .filter((p): p is Extract<MessagePart, { content: string }> => 'content' in p && p.type === 'thought')
                .map(p => p.content.trim())
                .filter(Boolean)
                .join('\n\n');
            return partThoughts || '';
        })();

        const turnDurationMs = turnStartTime ? Math.round(performance.now() - turnStartTime) : (msg.timestamp ? (Date.now() - msg.timestamp) : undefined);

        return {
            ...msg,
            timestamp: msg.timestamp || Date.now(),
            isStreaming: false,
            isInterrupted: isError || isStopped,
            isError: isError && !isStopped,
            text: visibleText,
            thought: effectiveThought,
            parts: finalizedParts.length > 0 ? finalizedParts : undefined,
            errorMessage: (isError && !isStopped) ? errorText : undefined,
            usage: usageData,
            durationMs: turnDurationMs,
        };
    }));
}
