import { useState, useMemo } from 'react';
import { ChatMessage } from '../../../types';
import { chatSessionCache } from '../../../store/chatSessionCache';

export interface UseChatUsageMetricsOptions {
    activeSessionId?: string;
    history: ChatMessage[];
}

export interface UseChatUsageMetricsReturn {
    liveTurnUsage: { normal_input: number; cached_input: number; output_tokens: number } | null;
    setLiveTurnUsage: React.Dispatch<React.SetStateAction<{ normal_input: number; cached_input: number; output_tokens: number } | null>>;
    currentSessionUsage: { normal: number; cached: number; output: number; total: number };
    contextPercentage: number;
}

export function useChatUsageMetrics({
    activeSessionId,
    history,
}: UseChatUsageMetricsOptions): UseChatUsageMetricsReturn {
    const [liveTurnUsage, setLiveTurnUsage] = useState<{ normal_input: number; cached_input: number; output_tokens: number } | null>(null);

    const currentSessionUsage = useMemo(() => {
        // 1. Live turn usage if currently streaming or recently updated
        if (liveTurnUsage && ((liveTurnUsage.normal_input || 0) + (liveTurnUsage.cached_input || 0) + (liveTurnUsage.output_tokens || 0) > 0)) {
            const normal = liveTurnUsage.normal_input || 0;
            const cached = liveTurnUsage.cached_input || 0;
            const output = liveTurnUsage.output_tokens || 0;
            return { normal, cached, output, total: normal + cached + output };
        }

        // 2. Persisted / cached session usage from chatSessionCache or localStorage
        if (activeSessionId) {
            const cachedUsage = chatSessionCache.getSessionUsage(activeSessionId);
            if (cachedUsage && ((cachedUsage.normal_input || 0) > 0 || (cachedUsage.cached_input || 0) > 0 || (cachedUsage.total_tokens || 0) > 0)) {
                return {
                    normal: cachedUsage.normal_input || 0,
                    cached: cachedUsage.cached_input || 0,
                    output: cachedUsage.output_tokens || 0,
                    total: cachedUsage.total_tokens || (cachedUsage.normal_input + cachedUsage.cached_input + cachedUsage.output_tokens)
                };
            }
        }

        // 3. Scan history in reverse for the last model message with usage (zero array allocation)
        let lastModelMsg: ChatMessage | undefined;
        for (let i = history.length - 1; i >= 0; i--) {
            const m = history[i];
            if ((m.role === 'model' || (m.role as any) === 'assistant') && m.usage) {
                lastModelMsg = m;
                break;
            }
        }
        if (lastModelMsg?.usage) {
            const u = lastModelMsg.usage as any;
            const cached = u.cached_input ?? u.cachedTokens ?? 0;
            const normal = u.normal_input ?? Math.max(0, (u.promptTokens ?? 0) - cached);
            const output = u.output_tokens ?? u.completionTokens ?? 0;
            const total = u.totalTokens || (normal + cached + output);
            if (total > 0) {
                return { normal, cached, output, total };
            }
        }

        // 4. Fallback estimation based on conversation text length in history
        if (history.length > 0) {
            const totalChars = history.reduce((acc, m) => acc + (m.text?.length || 0), 0);
            const estimatedTokens = Math.max(100, Math.round(totalChars / 4));
            const baseSystemPromptTokens = 3500;
            const total = estimatedTokens + baseSystemPromptTokens;
            return {
                normal: estimatedTokens,
                cached: baseSystemPromptTokens,
                output: Math.round(estimatedTokens * 0.2),
                total
            };
        }

        return { normal: 0, cached: 0, output: 0, total: 0 };
    }, [liveTurnUsage, activeSessionId, history]);

    const contextPercentage = useMemo(() => {
        if (!currentSessionUsage || currentSessionUsage.total === 0) return 0;
        const maxTokens = 150000;
        return Math.max(1, Math.min(100, Math.round((currentSessionUsage.total / maxTokens) * 100)));
    }, [currentSessionUsage]);

    return {
        liveTurnUsage,
        setLiveTurnUsage,
        currentSessionUsage,
        contextPercentage,
    };
}
