/**
 * InlineToolGroup.tsx
 * Ultra-minimal inline tool card component for the interleaved chat renderer.
 * Follows the unified ChatTurnModifiedFiles card architecture:
 * - 100% solid borderless surfaces (#161B24 card, #12151D inner items, #1E2430 buttons)
 * - Smooth downward reveal with animate-in fade-in slide-in-from-top-1 duration-200
 * - Rigid layout with no horizontal squeezing or position jitter
 * - Dedicated w-6 h-6 expand/collapse button with material keyboard_arrow_down/up
 */

import React, { useState, useEffect, useRef } from 'react';
import { AgentStep } from '../../types';
import DelegationVisualizer from './DelegationVisualizer';
import { getLastUniqueToolIcons, formatLatency, getStepDisplayInfo } from './ToolIcons';
import { Check, Loader2, AlertCircle } from 'lucide-react';

import { SerialToolCard } from './tools/SerialToolCard';
import { VoiceResponseCard } from './tools/VoiceResponseCard';
import { SubAgentExecutionCard } from './tools/SubAgentExecutionCard';
import { InlineToolRow, ToolDetailContent, parseStepToolDetails } from './tools/InlineToolRow';
import { segmentToolSteps, isSubAgentStep } from './tools/voiceStepUtils';

// Re-export subcomponents and helpers for backward compatibility
export { SerialToolCard } from './tools/SerialToolCard';
export { VoiceResponseCard } from './tools/VoiceResponseCard';
export { SubAgentExecutionCard } from './tools/SubAgentExecutionCard';
export { InlineToolRow, ToolDetailContent } from './tools/InlineToolRow';
export { ShoppeeToolRow } from './tools/ShoppeeToolRow';
export {
  HighlightedCode,
  formatToolResult,
  TerminalResult,
  buildToolLabel,
} from './tools/toolFormatUtils';

interface InlineToolGroupProps {
  steps: AgentStep[];
  isStreaming: boolean;
  defaultExpanded?: boolean;
}

/**
 * RollingNumber: Smooth vertical scroll-up transition for changing tool count numbers.
 */
function RollingNumber({ value }: { value: number }) {
  const [current, setCurrent] = React.useState(value);
  const [prev, setPrev] = React.useState<number | null>(null);

  React.useEffect(() => {
    if (value !== current) {
      setPrev(current);
      setCurrent(value);
      const timer = setTimeout(() => {
        setPrev(null);
      }, 280);
      return () => clearTimeout(timer);
    }
  }, [value, current]);

  return (
    <span className="relative inline-flex h-[18px] min-w-[7px] overflow-hidden align-baseline justify-center font-semibold">
      {prev !== null && (
        <span
          key={`prev-${prev}`}
          className="absolute inset-0 flex items-center justify-center pointer-events-none select-none text-text-primary"
          style={{
            animation: 'toolNumRollUpOut 280ms cubic-bezier(0.16, 1, 0.3, 1) forwards'
          }}
        >
          {prev}
        </span>
      )}
      <span
        key={`curr-${current}`}
        className="inline-flex items-center justify-center select-none text-text-primary"
        style={{
          animation: prev !== null ? 'toolNumRollUpIn 280ms cubic-bezier(0.16, 1, 0.3, 1) forwards' : 'none'
        }}
      >
        {current}
      </span>
    </span>
  );
}

export function InlineToolGroup({ steps, isStreaming, defaultExpanded }: InlineToolGroupProps) {
  if (!steps || steps.length === 0) return null;

  const delegationTools = ['cloud_knowledge_agent', 'data_agent'];
  if (steps.length === 1 && delegationTools.includes(steps[0].tool || '')) {
    return <DelegationVisualizer step={steps[0]} isStreaming={isStreaming} />;
  }

  const segments = segmentToolSteps(steps);
  if (segments.length === 1 && segments[0].kind === 'voice') {
    return (
      <div className="my-1.5 w-full min-w-0">
        <VoiceResponseCard step={segments[0].step} isStreaming={isStreaming} />
      </div>
    );
  }

  if (segments.length === 1 && segments[0].kind === 'subagent') {
    return (
      <div className="my-1.5 w-full min-w-0">
        <SubAgentExecutionCard steps={segments[0].steps} step={segments[0].step} isStreaming={isStreaming} defaultExpanded={defaultExpanded} />
      </div>
    );
  }

  if (segments.length > 1) {
    return (
      <div className="w-full min-w-0">
        {segments.map((seg, segIdx) => {
          if (seg.kind === 'voice') {
            return (
              <div key={seg.step.id || `voice-${segIdx}`} className="my-1.5 w-full min-w-0">
                <VoiceResponseCard step={seg.step} isStreaming={isStreaming} />
              </div>
            );
          }
          if (seg.kind === 'subagent') {
            return (
              <div key={seg.step.id || `subagent-${segIdx}`} className="my-1.5 w-full min-w-0">
                <SubAgentExecutionCard steps={seg.steps} step={seg.step} isStreaming={isStreaming} defaultExpanded={defaultExpanded} />
              </div>
            );
          }
          return (
            <ToolBatchGroup
              key={`tools-${segIdx}-${seg.steps[0]?.id || segIdx}`}
              steps={seg.steps}
              isStreaming={isStreaming}
              defaultExpanded={defaultExpanded}
            />
          );
        })}
      </div>
    );
  }

  return (
    <ToolBatchGroup
      steps={segments[0]?.kind === 'tools' ? segments[0].steps : steps}
      isStreaming={isStreaming}
      defaultExpanded={defaultExpanded}
    />
  );
}

function ToolBatchGroup({ steps, isStreaming, defaultExpanded }: InlineToolGroupProps) {
  if (!steps || steps.length === 0) return null;

  const isAllCompleted = steps.every(
    (s) => s.status === 'complete' || s.status === 'failed' || (!isStreaming && s.details?.result !== undefined)
  );
  const isAnyRunning = steps.some((s) => s.status === 'running' || s.status === 'pending');
  const runningStepIdx = steps.findIndex((s) => s.status === 'running' || s.status === 'pending');
  const activeStep = runningStepIdx !== -1 ? steps[runningStepIdx] : null;
  const isRunning = isStreaming && isAnyRunning;
  const hasFailed = steps.some((s) => s.status === 'failed' || (!isStreaming && (s.status === 'running' || s.status === 'pending') && !s.details?.result) || !!s.details?.error);

  const [isExpanded, setIsExpanded] = useState<boolean>(() => {
    if (defaultExpanded !== undefined) return defaultExpanded;
    return false;
  });

  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const userInteractedRef = useRef(false);
  const prevAllCompletedRef = useRef(isAllCompleted);

  useEffect(() => {
    if (defaultExpanded !== undefined) return;
    if (userInteractedRef.current) return;
    if (isAllCompleted && !prevAllCompletedRef.current) {
      setIsExpanded(false);
    }
    prevAllCompletedRef.current = isAllCompleted;
  }, [isStreaming, isAllCompleted, defaultExpanded]);

  useEffect(() => {
    if (!isRunning) {
      setLiveElapsedMs(0);
      return;
    }
    const startTime = Date.now();
    const interval = setInterval(() => {
      setLiveElapsedMs(Date.now() - startTime);
    }, 500);
    return () => clearInterval(interval);
  }, [isRunning, runningStepIdx]);

  // ── 1. Single Tool Card ───────────────────────────────────────────────────
  if (steps.length === 1) {
    const step = steps[0];
    if (step.tool === 'manage_serial') {
      return (
        <div className="my-1.5 w-full min-w-0">
          <SerialToolCard step={step} isStreaming={isStreaming} />
        </div>
      );
    }

    if (step.tool === 'voice_response' || step.tool === 'voice_output') {
      return (
        <div className="my-1.5 w-full min-w-0">
          <VoiceResponseCard step={step} isStreaming={isStreaming} />
        </div>
      );
    }

    if (isSubAgentStep(step)) {
      return (
        <div className="my-1.5 w-full min-w-0">
          <SubAgentExecutionCard step={step} isStreaming={isStreaming} defaultExpanded={defaultExpanded} />
        </div>
      );
    }

    const details = parseStepToolDetails(step, 0, steps, isStreaming, isExpanded);
    const isRunning = isStreaming && details.isActive;
    const durationStr = details.displayInfo.durationMs > 0 ? formatLatency(details.displayInfo.durationMs) : '';

    return (
      <div 
        className="w-full min-w-0 bg-card rounded-xl shadow-none border-none p-2.5 my-2 transition-all select-none"
      >
        {/* Header Row */}
        <div className="flex items-center justify-between select-none">
          {/* Clickable Left */}
          <div
            onClick={() => {
              userInteractedRef.current = true;
              setIsExpanded((prev) => !prev);
            }}
            className="flex items-center gap-2.5 cursor-pointer group py-0.5 px-1 rounded-lg hover:bg-bg-hover transition-colors min-w-0 flex-1 mr-2"
          >
            <div className="w-5 h-5 rounded-full bg-elevated flex items-center justify-center ring-2 ring-card text-text-primary shrink-0 shadow-none">
              {details.displayInfo.icon}
            </div>
            <span className="text-[12px] font-medium text-text-primary group-hover:text-text-primary tracking-tight truncate">
              {details.displayInfo.actionTitle}
            </span>
          </div>

          {/* Right: duration + status + collapse/expand button */}
          <div className="flex items-center gap-1.5 shrink-0">
            {durationStr ? (
              <span className="text-[11px] font-sans text-text-secondary font-medium">
                {durationStr}
              </span>
            ) : details.displayInfo.resultMeta ? (
              <span className="text-[11px] font-sans text-text-secondary font-medium">
                {details.displayInfo.resultMeta}
              </span>
            ) : null}

            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 text-accent-blue animate-spin shrink-0" />
            ) : step.status === 'failed' ? (
              <AlertCircle className="w-3.5 h-3.5 text-accent-rose shrink-0" />
            ) : (
              <Check className="w-3.5 h-3.5 text-accent-emerald stroke-[2.5] shrink-0" />
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                userInteractedRef.current = true;
                setIsExpanded((prev) => !prev);
              }}
              className="inline-flex items-center justify-center w-6 h-6 rounded-lg text-text-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover transition-all border-none cursor-pointer shrink-0 shadow-none"
              title={isExpanded ? 'Collapse' : 'Expand'}
            >
              <span className="material-symbols-outlined text-[15px] leading-none">
                {isExpanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
              </span>
            </button>
          </div>
        </div>

        {/* Smooth Reveal Dropdown */}
        {isExpanded && (
          <div className="mt-2.5 pt-2 border-t border-border-dim animate-in fade-in slide-in-from-top-1 duration-200">
            <div className="p-1 border-none bg-transparent shadow-none">
              <ToolDetailContent
                step={step}
                edits={details.edits}
                argEntries={details.argEntries}
                isSearchTool={details.isSearchTool}
                searchSummary={details.searchSummary}
                contentCode={details.contentCode}
                extension={details.extension}
                resultText={details.resultText}
                toolDescription={details.toolDescription}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── 2. Batched Tools Card ─────────────────────────────────────────────────
  let totalDurationMs = 0;
  steps.forEach((s, idx) => {
    const info = getStepDisplayInfo(s, idx, steps);
    totalDurationMs += info.durationMs;
  });
  const currentTotalMs = totalDurationMs + (isRunning ? liveElapsedMs : 0);
  const durationStr = currentTotalMs > 0 ? formatLatency(currentTotalMs) : '';
  const toolIcons = getLastUniqueToolIcons(steps, 3);
  const count = steps.length;
  const activeStepInfo = activeStep ? getStepDisplayInfo(activeStep, runningStepIdx, steps) : null;

  return (
    <div 
      className="w-full min-w-0 bg-card rounded-xl shadow-none border-none p-2.5 my-2 transition-all select-none"
    >
      <style>{`
        @keyframes toolNumRollUpIn {
          from { transform: translateY(100%); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        @keyframes toolNumRollUpOut {
          from { transform: translateY(0); opacity: 1; }
          to { transform: translateY(-100%); opacity: 0; }
        }
        @keyframes toolIconSlideIn {
          from { opacity: 0; transform: translateX(8px) scale(0.85); }
          to { opacity: 1; transform: translateX(0); }
        }
      `}</style>

      {/* Header Row */}
      <div className="flex items-center justify-between select-none">
        {/* Clickable Left */}
        <div
          onClick={() => {
            userInteractedRef.current = true;
            setIsExpanded((prev) => !prev);
          }}
          className="flex items-center gap-2.5 cursor-pointer group py-0.5 px-1 rounded-lg hover:bg-bg-hover transition-colors min-w-0 flex-1 mr-2"
        >
          {/* Tool Icons Cluster - Max 3 with FIFO slide-in */}
          <div className="flex -space-x-1.5 items-center shrink-0">
            {toolIcons.map((item, i) => (
              <div
                key={item.id}
                className="w-5 h-5 rounded-full bg-elevated flex items-center justify-center ring-2 ring-card text-text-primary shrink-0 shadow-none transition-all duration-300 ease-out"
                style={{
                  zIndex: i + 1,
                  animation: 'toolIconSlideIn 280ms cubic-bezier(0.16, 1, 0.3, 1) forwards'
                }}
              >
                {item.icon}
              </div>
            ))}
          </div>

          <span className="text-[12px] font-medium text-text-primary group-hover:text-text-primary tracking-tight flex items-center gap-1.5 truncate">
            {isRunning ? (
              <>
                <span className="text-text-secondary">Using</span>
                <RollingNumber value={count} />
                <span className="text-text-secondary">{count === 1 ? 'tool' : 'tools'}</span>
                {activeStepInfo?.actionTitle && (
                  <>
                    <span className="text-text-tertiary font-normal">·</span>
                    <span className="text-text-primary truncate">{activeStepInfo.actionTitle}</span>
                  </>
                )}
              </>
            ) : (
              <>
                <span>Used</span>
                <RollingNumber value={count} />
                <span>{count === 1 ? 'tool' : 'tools'}</span>
              </>
            )}
          </span>
        </div>

        {/* Right: duration + status spinner + collapse/expand button */}
        <div className="flex items-center gap-1.5 shrink-0">
          {durationStr && (
            <span className={`text-[11px] font-sans font-medium ${isRunning ? 'text-accent-blue font-semibold' : 'text-text-secondary'}`}>
              {durationStr}
            </span>
          )}

          {isRunning ? (
            <Loader2 className="w-3.5 h-3.5 text-accent-blue animate-spin shrink-0" />
          ) : hasFailed ? (
            <AlertCircle className="w-3.5 h-3.5 text-accent-rose shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-accent-emerald stroke-[2.5] shrink-0" />
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              userInteractedRef.current = true;
              setIsExpanded((prev) => !prev);
            }}
            className="inline-flex items-center justify-center w-6 h-6 rounded-lg text-text-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover transition-all border-none cursor-pointer shrink-0 shadow-none"
            title={isExpanded ? 'Collapse tools' : 'Expand tools'}
          >
            <span className="material-symbols-outlined text-[15px] leading-none">
              {isExpanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
            </span>
          </button>
        </div>
      </div>

      {/* Smooth Reveal Dropdown */}
      {isExpanded && (
        <div className="space-y-0.5 mt-2.5 pt-2 border-t border-border-dim animate-in fade-in slide-in-from-top-1 duration-200">
          {steps.map((step, idx) => {
            if (step.tool === 'manage_serial') {
              return (
                <SerialToolCard
                  key={step.id || `step-${idx}`}
                  step={step}
                  isStreaming={isStreaming}
                />
              );
            }

            if (step.tool === 'voice_response' || step.tool === 'voice_output') {
              return (
                <VoiceResponseCard
                  key={step.id || `step-${idx}`}
                  step={step}
                  isStreaming={isStreaming}
                />
              );
            }

            return (
              <InlineToolRow
                key={step.id || `step-${idx}`}
                step={step}
                isStreaming={isStreaming}
                siblingSteps={steps}
                stepIndex={idx}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export default InlineToolGroup;
