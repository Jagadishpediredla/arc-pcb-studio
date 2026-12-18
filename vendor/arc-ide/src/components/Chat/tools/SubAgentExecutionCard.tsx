/**
 * SubAgentExecutionCard.tsx
 *
 * Minimalist single-bar Main Agent ↔ Sub-Agent communication indicator:
 * - Main Agent icon + Sub-Agent icon connected by a directional arrow:
 *   - Animated forward arrow (→) while Main Agent consults the Sub-Agent.
 *   - Animated reverse arrow (←) while Sub-Agent is responding back.
 * - Single concise status line describing what is happening.
 * - No expanded prompt card, no 1/2 counters, strictly borderless solid dark surface.
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { AgentStep } from '../../../types';
import { subAgentDraftManager, SubAgentDraft } from '../../../services/agents/orchestration/SubAgentDraftManager';
import { CANONICAL_AGENTS } from '../../../services/agents/canonicalAgentNames';
import { Check, Loader2, AlertCircle } from 'lucide-react';

export interface SubAgentExecutionCardProps {
    step?: AgentStep;
    steps?: AgentStep[];
    isStreaming?: boolean;
    defaultExpanded?: boolean;
}

const SPECIALIST_CONFIG: Record<string, { label: string; icon: string; color: string }> = {
    PICO: {
        label: CANONICAL_AGENTS.PICO.displayName,
        icon: CANONICAL_AGENTS.PICO.icon,
        color: CANONICAL_AGENTS.PICO.color,
    },
    OFFICE: {
        label: CANONICAL_AGENTS.OFFICE.displayName,
        icon: CANONICAL_AGENTS.OFFICE.icon,
        color: CANONICAL_AGENTS.OFFICE.color,
    },
    SHOPPEE: {
        label: CANONICAL_AGENTS.SHOPPEE.displayName,
        icon: CANONICAL_AGENTS.SHOPPEE.icon,
        color: CANONICAL_AGENTS.SHOPPEE.color,
    },
};

function getSpecialistMeta(step?: AgentStep | null) {
    const rawSpecialist = (step?.details?.args?.specialist || step?.details?.args?.agent || '').trim().toUpperCase();
    const normalizedSpecialist = rawSpecialist;
    const config = SPECIALIST_CONFIG[normalizedSpecialist] || {
        label: rawSpecialist ? rawSpecialist.charAt(0) + rawSpecialist.slice(1).toLowerCase() : 'Sub-Agent',
        icon: 'account_tree',
        color: 'text-violet-400',
    };
    return { rawSpecialist, normalizedSpecialist, config };
}

export const SubAgentExecutionCard: React.FC<SubAgentExecutionCardProps> = ({
    step,
    steps,
    isStreaming = false,
}) => {
    const allSteps = useMemo<AgentStep[]>(() => {
        if (steps && steps.length > 0) return steps;
        if (step) return [step];
        return [];
    }, [step, steps]);

    if (allSteps.length === 0) return null;

    // Focus on the currently running step, or otherwise the latest step in the turn
    const activeStep = useMemo(() => {
        const running = allSteps.find((s) => s.status === 'running' || s.status === 'pending');
        return running || allSteps[allSteps.length - 1];
    }, [allSteps]);

    const { normalizedSpecialist, config } = getSpecialistMeta(activeStep);
    const targetJobId = activeStep.details?.args?.job_id || activeStep.details?.args?.jobId || activeStep.details?.invocationId;

    const [draft, setDraft] = useState<SubAgentDraft | undefined>(() => {
        return subAgentDraftManager.resolveDraft(targetJobId || normalizedSpecialist);
    });

    useEffect(() => {
        const syncDraft = () => {
            const current = subAgentDraftManager.resolveDraft(targetJobId || normalizedSpecialist);
            setDraft(current);
        };
        syncDraft();

        const unsubscribe = subAgentDraftManager.subscribe((updatedDraft) => {
            if (
                (targetJobId && updatedDraft.jobId === targetJobId) ||
                (normalizedSpecialist && updatedDraft.specialist === normalizedSpecialist)
            ) {
                setDraft({ ...updatedDraft });
            }
        });

        return () => {
            unsubscribe();
        };
    }, [targetJobId, normalizedSpecialist]);

    const anyStepRunning = allSteps.some((s) => s.status === 'running' || s.status === 'pending');
    const allStepsCompleted = allSteps.every((s) => s.status === 'complete' || (!isStreaming && s.details?.result !== undefined));
    const anyStepFailed = allSteps.some((s) => s.status === 'failed') || draft?.status === 'failed';
    const isDraftRunning = isStreaming && draft?.status === 'running';
    const isRunning = Boolean(isStreaming && (isDraftRunning || anyStepRunning || !allStepsCompleted));

    // Elapsed seconds while active
    const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
    const startMsRef = useRef<number>(Date.now());
    useEffect(() => {
        if (!isRunning) return;
        startMsRef.current = draft?.createdAt || Date.now();
        const interval = setInterval(() => {
            setElapsedSeconds(Math.max(1, Math.floor((Date.now() - startMsRef.current) / 1000)));
        }, 1000);
        return () => clearInterval(interval);
    }, [isRunning, draft?.createdAt]);

    const durationDisplay = useMemo(() => {
        if (isRunning) return elapsedSeconds > 0 ? `${elapsedSeconds}s` : '';
        const dur = draft?.durationMs || (draft?.completedAt && draft.createdAt ? draft.completedAt - draft.createdAt : 0);
        if (dur > 0) return `${(dur / 1000).toFixed(1)}s`;
        return '';
    }, [isRunning, elapsedSeconds, draft?.durationMs, draft?.completedAt, draft?.createdAt]);

    const toolSteps = draft?.toolSteps || [];
    const finalResponse = draft?.finalResponse || (typeof activeStep.details?.result === 'string' ? activeStep.details.result : '');
    const isResponding = Boolean(finalResponse) || (!isRunning && !anyStepFailed);

    // Concise 1-line status describing what is happening
    const statusMessage = useMemo(() => {
        if (anyStepFailed) {
            return `${config.label} couldn't complete the request`;
        }
        if (isRunning) {
            if (finalResponse) {
                return `${config.label} responding to Arc...`;
            }
            const latestTool = toolSteps[toolSteps.length - 1];
            if (latestTool) {
                const detail = latestTool.description || latestTool.toolName.replace(/_/g, ' ');
                return `${config.label}: ${detail}`;
            }
            if (draft?.intent) {
                return `Asking ${config.label} · ${draft.intent}`;
            }
            return `Consulting ${config.label}...`;
        }
        return toolSteps.length > 0
            ? `${config.label} replied (${toolSteps.length} ${toolSteps.length === 1 ? 'step' : 'steps'})`
            : `${config.label} replied`;
    }, [anyStepFailed, isRunning, finalResponse, toolSteps, draft?.intent, config.label]);

    // Directional arrow: forward (→) when consulting, reverse (←) when sub-agent responds
    const arrowName = isResponding ? 'arrow_back' : 'arrow_forward';
    const arrowMotionClass = anyStepFailed
        ? 'text-accent-rose'
        : isRunning
        ? isResponding
            ? 'text-emerald-400 arc-talk-arrow-reverse'
            : 'text-sky-400 arc-talk-arrow-forward'
        : 'text-emerald-400/80';

    return (
        <div className="w-full min-w-0 bg-card rounded-[12px] shadow-[0_4px_16px_rgba(0,0,0,0.35)] border-0 my-1.5 px-3 py-2 flex items-center justify-between gap-2.5 select-none font-sans">
            {/* Left: Main Agent icon <-> Sub-Agent icon + short status message */}
            <div className="flex items-center gap-2 min-w-0 flex-1">
                <div
                    className={`w-6 h-6 rounded-lg bg-elevated flex items-center justify-center text-sky-400 shrink-0 transition-transform duration-300 ${
                        isRunning && !isResponding ? 'scale-105' : ''
                    }`}
                    title="Main Agent"
                >
                    <span className="material-symbols-outlined text-[14px]">auto_awesome</span>
                </div>

                <span
                    className={`material-symbols-outlined text-[14px] shrink-0 transition-colors duration-300 ${arrowMotionClass}`}
                    aria-hidden="true"
                >
                    {arrowName}
                </span>

                <div
                    className={`w-6 h-6 rounded-lg bg-elevated flex items-center justify-center ${config.color} shrink-0 transition-transform duration-300 ${
                        isRunning && isResponding ? 'scale-105' : ''
                    }`}
                    title={config.label}
                >
                    <span className="material-symbols-outlined text-[14px]">{config.icon}</span>
                </div>

                <span className="text-[12.5px] font-medium text-text-primary truncate">
                    {statusMessage}
                </span>
            </div>

            {/* Right: Lightweight duration + completion indicator */}
            <div className="flex items-center gap-2 shrink-0">
                {durationDisplay && (
                    <span className="text-[11px] font-mono text-text-secondary">
                        {durationDisplay}
                    </span>
                )}

                {isRunning ? (
                    <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
                ) : anyStepFailed ? (
                    <AlertCircle className="w-3.5 h-3.5 text-accent-rose shrink-0" />
                ) : (
                    <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[2.5] shrink-0" />
                )}
            </div>
        </div>
    );
};

export default SubAgentExecutionCard;
