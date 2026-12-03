/**
 * UsageStats - Token usage display & Debug Info (collapsible)
 * Premium industrial design for Arc IDE
 */

import React, { useState } from 'react';
import { getModelPricing, calculateCredits } from '../../services/modelStore';

interface TokenUsage {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
    estimatedCost?: number;
    providerCallCount?: number;
    totalTurns?: number;
    provider?: string;
    model?: string;
    // Fallback names from GenAI
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedTokenCount?: number;
    isExplicitCache?: boolean;
}

interface UsageStatsProps {
    usage: TokenUsage;
    isExpanded?: boolean;
    onToggle?: () => void;
}

export const UsageStats: React.FC<UsageStatsProps> = ({ usage, isExpanded: controlledExpanded, onToggle }) => {
    const [localExpanded, setLocalExpanded] = useState(false);
    const isExpanded = controlledExpanded !== undefined ? controlledExpanded : localExpanded;

    const handleToggle = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (onToggle) {
            onToggle();
        } else {
            setLocalExpanded(prev => !prev);
        }
    };

    if (!usage) return null;

    // Normalize fields (handle both snake_case and camelCase variants)
    const prompt = usage.promptTokens ?? usage.promptTokenCount ?? (usage as any).prompt_tokens ?? (usage as any).normal_input ?? 0;
    const completion = usage.completionTokens ?? usage.candidatesTokenCount ?? (usage as any).completion_tokens ?? (usage as any).output_tokens ?? 0;
    const cached = usage.cachedTokens ?? usage.cachedTokenCount ?? (usage as any).cached_tokens ?? (usage as any).cached_input ?? 0;
    const total = usage.totalTokens ?? usage.totalTokenCount ?? (usage as any).total_tokens ?? (prompt + completion);
    const turns = usage.totalTurns ?? 0;
    const providerCalls = usage.providerCallCount ?? (usage as any).provider_call_count ?? 0;
    const model = usage.model || (usage as any).model_name || (usage as any).model_id || '';
    const provider = usage.provider || (usage as any).provider_name || 'unknown';

    // Calculate cost from modelStore pricing (live, matches owner_models.json)
    const pricing = model ? getModelPricing(model) : null;
    const normalInput = (usage as any).normal_input !== undefined 
        ? Number((usage as any).normal_input)
        : (total > (cached + completion) ? Math.max(0, total - cached - completion) : (prompt > cached ? prompt - cached : prompt));

    const estimatedCost: number = (() => {
        if (usage.estimatedCost != null) return usage.estimatedCost;
        if (!pricing) return 0;
        return (
            (cached * pricing.cached_input_per_1m) +
            (normalInput * pricing.input_per_1m) +
            (completion * pricing.output_per_1m)
        ) / 1_000_000;
    })();

    // Credits used this turn (from modelStore formula)
    const credits = model
        ? calculateCredits(model, cached, normalInput, completion)
        : estimatedCost * 2500;

    const costStr = estimatedCost < 0.0001 ? `< $0.0001` : `$${estimatedCost.toFixed(4)}`;
    const creditsStr = credits < 0.001 ? `< 0.001` : credits.toFixed(3);

    // Cache efficiency
    const cacheEfficiency = total > 0 ? Math.round((cached / total) * 100) : 0;

    return (
        <div className="mt-2 group/debug select-none max-w-full overflow-hidden">
            {/* Header / Summary Line */}
            <div
                className={`
                    flex items-center gap-3 px-2 py-1.5 rounded-lg transition-all cursor-pointer
                    ${isExpanded ? 'bg-white/[0.04] shadow-inner' : 'hover:bg-white/[0.03]'}
                `}
                onClick={handleToggle}
            >
                <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                    <span className="material-symbols-outlined text-amber-500/90" style={{ fontSize: '14px' }}>
                        {isExpanded ? 'remove' : 'analytics'}
                    </span>
                    <span className="text-[10px] font-bold text-text-secondary whitespace-nowrap">
                        {total.toLocaleString()} <span className="opacity-40 font-normal ml-0.5">tokens</span>
                    </span>
                </div>

                {cached > 0 && cacheEfficiency > 5 && (
                    <div className="flex items-center gap-1 text-emerald-400/90 font-bold text-[10px] shrink-0" title={`${cached.toLocaleString()} tokens served from cache`}>
                        <span className="material-symbols-outlined shrink-0" style={{ fontSize: '12px' }}>bolt</span>
                        <span>{cacheEfficiency}% cached</span>
                    </div>
                )}

                {/* Credits badge - primary display */}
                <div className="flex items-center gap-1 text-[10px] ml-auto shrink-0">
                    <div className="flex items-center gap-1 text-violet-400/90 font-bold" title="ARC Credits used this turn">
                        <span className="material-symbols-outlined shrink-0" style={{ fontSize: '11px' }}>toll</span>
                        <span className="font-black tracking-tight">{creditsStr}</span>
                        <span className="opacity-40 font-normal text-[9px]">cr</span>
                    </div>
                    <span className="opacity-20 mx-0.5">·</span>
                    <div className="flex items-center gap-1 text-sky-400/90" title="Estimated API cost">
                        <span className="opacity-40 font-bold tracking-tighter text-[9px]">$</span>
                        <span className="font-black tracking-tight">{estimatedCost < 0.0001 ? '<.0001' : estimatedCost.toFixed(4)}</span>
                    </div>
                </div>

                <span className={`
                    material-symbols-outlined text-[14px] text-text-tertiary transition-transform duration-300 shrink-0
                    ${isExpanded ? 'rotate-180 opacity-60' : 'opacity-40'}
                `}>
                    expand_more
                </span>
            </div>

            {/* Collapsible Details */}
            {isExpanded && (
                <div className="mt-1.5 p-3 rounded-xl bg-white/[0.02] border border-white/5 animate-in fade-in zoom-in-95 duration-200 origin-top">
                    <div className="space-y-3">
                        {/* Token Breakdown */}
                        <div className="space-y-0 text-[10px]">
                            <div className="flex justify-between items-center py-1.5 border-b border-white/[0.03]">
                                <span className="text-emerald-400/70 flex items-center gap-1">
                                    <span className="material-symbols-outlined" style={{ fontSize: '11px' }}>bolt</span>
                                    Cached Input
                                </span>
                                <span className="text-emerald-400 font-sans">{cached.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between items-center py-1.5 border-b border-white/[0.03]">
                                <span className="text-blue-400/70 flex items-center gap-1">
                                    <span className="material-symbols-outlined" style={{ fontSize: '11px' }}>input</span>
                                    Normal Input
                                </span>
                                <span className="text-blue-400 font-sans">{normalInput.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between items-center py-1.5 border-b border-white/[0.03]">
                                <span className="text-purple-400/70 flex items-center gap-1">
                                    <span className="material-symbols-outlined" style={{ fontSize: '11px' }}>output</span>
                                    Output
                                </span>
                                <span className="text-purple-400 font-sans">{completion.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between items-center py-1.5 border-b border-white/[0.03]">
                                <span className="text-text-tertiary">Total</span>
                                <span className="text-text-primary font-sans font-bold">{total.toLocaleString()}</span>
                            </div>
                            {turns > 0 && (
                                <div className="flex justify-between items-center py-1.5 border-b border-white/[0.03]">
                                    <span className="text-text-tertiary">LLM Turns</span>
                                    <span className="text-text-primary font-sans">{turns}</span>
                                </div>
                            )}
                        </div>

                        {/* Pricing source indicator */}
                        {pricing && (
                            <div className="text-[9px] text-text-tertiary/50 flex items-center gap-1">
                                <span className="material-symbols-outlined" style={{ fontSize: '9px' }}>verified</span>
                                Pricing from model registry
                            </div>
                        )}

                        {/* Cost + Credits Summary */}
                        <div className="mt-1 pt-2 border-t border-white/[0.04] space-y-1.5">
                            <div className="flex items-center justify-between">
                                <span className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold">API Cost</span>
                                <span className="text-[12px] font-bold text-sky-400">{costStr}</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold">ARC Credits</span>
                                <span className="text-[12px] font-bold text-violet-400">{creditsStr} cr</span>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default UsageStats;
