/**
 * InlineToolRow.tsx
 * Interactive inline tool execution row with expandable arguments,
 * logic modification diffs, and gated Human-In-The-Loop (HIL) authorization.
 */

import React, { useState, useEffect } from 'react';
import { Check, Loader2, AlertCircle } from 'lucide-react';
import { AgentStep } from '../../../types';
import { adkClient } from '../../../services/adk/adkClient';
import PipelineVisualizer from '../PipelineVisualizer';
import { getStepDisplayInfo } from '../ToolIcons';
import { ShoppeeToolRow } from './ShoppeeToolRow';
import { HardwareBuildCard } from './HardwareBuildCard';
import {
  formatToolResult,
  SKIP_KEYS,
} from './toolFormatUtils';
import { ToolDetailContent } from './InlineToolDetailContent';
export { ToolDetailContent };

export interface InlineToolRowProps {
  step: AgentStep;
  isStreaming: boolean;
  siblingSteps?: AgentStep[];
  stepIndex?: number;
}

export function parseStepToolDetails(
  step: AgentStep, 
  stepIndex: number = 0, 
  siblingSteps: AgentStep[] = [step],
  isStreaming: boolean = false,
  showDetails: boolean = true
) {
  const args = step.details?.args || {};
  const isPendingOrRunning = step.status === 'running' || step.status === 'pending';
  const isActive = Boolean(isStreaming && isPendingOrRunning && !step.details?.result);
  const isFailed = Boolean(step.status === 'failed' || (!isStreaming && isPendingOrRunning && !step.details?.result) || step.details?.error);
  const result = step.details?.result;
  const resultText = showDetails ? formatToolResult(result) : '';
  const toolDescription = args.explanation || args.description || args.reason || args.message || '';
  const displayInfo = getStepDisplayInfo(step, stepIndex, siblingSteps);

  const argEntries = !showDetails ? [] : Object.entries(args).filter(([k]) => !SKIP_KEYS.has(k)).sort(([a], [b]) => {
    const preferredOrder = new Map<string, number>([
      ['path', 0], ['file_path', 1], ['directory_path', 2], ['query', 3],
      ['pattern', 4], ['start_line', 5], ['end_line', 6], ['offset', 7],
      ['limit', 8], ['action', 9], ['name', 10], ['content', 11],
    ]);
    const aRank = preferredOrder.get(a) ?? 100;
    const bRank = preferredOrder.get(b) ?? 100;
    if (aRank !== bRank) return aRank - bRank;
    return a.localeCompare(b);
  });

  const contentCode = args.content || args.ReplacementContent;
  const fullPath = args.path || args.file_path || args.filename || args.TargetFile || args.AbsolutePath || '';
  const extension = fullPath ? String(fullPath).split('.').pop()?.toLowerCase() : 'plaintext';

  const edits: Array<{ old: string; new: string }> = [];
  if (showDetails && step.tool === 'edit_file') {
    if (args.edits && Array.isArray(args.edits)) {
      args.edits.forEach((e: any) => edits.push({ old: e.old_str, new: e.new_str }));
    } else if (args.old_string || args.new_string) {
      edits.push({ old: args.old_string || '', new: args.new_string || '' });
    } else if (args.ReplacementChunks && Array.isArray(args.ReplacementChunks)) {
      args.ReplacementChunks.forEach((c: any) => edits.push({ old: c.TargetContent || '', new: c.ReplacementContent || '' }));
    } else if (args.old_str || args.new_str) {
      edits.push({ old: args.old_str || '', new: args.new_str || '' });
    }
  }

  const isSearchTool = ['explore_codebase', 'rag_search'].includes(step.tool || '');
  let searchSummary = '';
  if (showDetails && isSearchTool && result) {
    try {
      const data = typeof result === 'string' ? JSON.parse(result) : result;
      const matches = data.matches || data.files || [];
      searchSummary = `Found ${matches.length} matches across the codebase.`;
    } catch {
      searchSummary = 'Search completed.';
    }
  }

  return {
    args,
    isActive,
    isFailed,
    result,
    resultText,
    toolDescription,
    displayInfo,
    argEntries,
    contentCode,
    extension,
    edits,
    isSearchTool,
    searchSummary,
  };
}

export function InlineToolRow({ step, isStreaming, siblingSteps, stepIndex }: InlineToolRowProps) {
  const isShoppeeTool = [
    'search_products',
    'get_product_details',
    'manage_cart',
    'compare_products',
    'manage_bom',
    'manage_inventory',
    'shoppee_component_intel',
    'show_ui_modal',
    'get_related_products',
    'scrape_url',
  ].includes(step.tool || '');

  if (isShoppeeTool) {
    return <ShoppeeToolRow step={step} isStreaming={isStreaming} />;
  }

  const args = step.details?.args || {};

  const isHardwareTool = [
    'compile_sketch',
    'upload_sketch',
    'compile_arduino_sketch',
    'upload_arduino_sketch',
  ].includes(step.tool || '') || (
    step.tool === 'manage_arduino_sketch' && ['compile', 'upload', 'verify'].includes(args.action || '')
  ) || (
    step.tool === 'arduino_cli' && (
      String(args.command || '').includes('compile') ||
      String(args.command || '').includes('upload') ||
      String(args.subcommand || '').includes('compile') ||
      String(args.subcommand || '').includes('upload')
    )
  );

  if (isHardwareTool) {
    return <HardwareBuildCard step={step} isStreaming={isStreaming} />;
  }

  const [open, setOpen] = useState(false);
  const isDone = step.status === 'complete' || step.status === 'failed' || (!isStreaming && step.details?.result !== undefined);
  const prevDoneRef = React.useRef(isDone);

  useEffect(() => {
    if (isDone && !prevDoneRef.current) {
      setOpen(false);
    }
    prevDoneRef.current = isDone;
  }, [isDone]);

  const [isAwaitingApproval, setIsAwaitingApproval] = useState(() => (step.id ? adkClient.isPendingHIL(step.id) : false));
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!step.id) return;
    const handleUpdate = () => {
      setIsAwaitingApproval(adkClient.isPendingHIL(step.id!));
    };
    window.addEventListener('arc-hil-state-change', handleUpdate);
    return () => window.removeEventListener('arc-hil-state-change', handleUpdate);
  }, [step.id]);

  useEffect(() => {
    const active = isStreaming && step.status === 'running' && !step.details?.result;
    if (!active || step.tool !== 'run_script') return;
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.round((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [isStreaming, step.status, step.details?.result, step.tool]);

  const parsed = parseStepToolDetails(step, stepIndex ?? 0, siblingSteps || [step], isStreaming, open || isAwaitingApproval);
  const {
    displayInfo,
    isActive,
    isFailed,
    resultText,
    toolDescription,
    argEntries,
    contentCode,
    extension,
    edits,
    isSearchTool,
    searchSummary
  } = parsed;

  const isArduinoUpload =
    (step.tool === 'manage_arduino_sketch' && args.action === 'upload') ||
    step.tool === 'upload_sketch' ||
    step.tool === 'upload_arduino_sketch' ||
    (step.tool === 'arduino_cli' && String(args.command || '').includes('upload'));

  const handleHILChoice = (choice: 'approve' | 'reject' | 'always_approve') => {
    if (step.id) {
      adkClient.resolveHILCall(step.id, choice);
    }
  };

  // Human-In-The-Loop approval card
  if (isAwaitingApproval) {
    return (
      <div className="my-1.5 p-3 rounded-xl bg-card shadow-card border-0 w-full min-w-0">
        <div className="flex items-start justify-between gap-3 mb-2.5">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg bg-primary-soft flex items-center justify-center">
              <span className="material-symbols-outlined text-[15px] text-primary-bright">gavel</span>
            </div>
            <div>
              <div className="text-[11px] font-bold text-text-primary tracking-wide uppercase">Tool Approval Required</div>
              <div className="text-[9px] text-text-tertiary mt-px">Local execution requires authorization</div>
            </div>
          </div>
          <span className="text-[8px] bg-primary-soft text-primary-bright px-2 py-0.5 rounded font-bold tracking-wider uppercase shrink-0">
            Gated
          </span>
        </div>

        <div className="p-2.5 bg-panel rounded-lg mb-3 font-sans text-[10px] leading-relaxed">
          <div className="flex items-center gap-1.5 text-primary-bright font-bold mb-1.5">
            <span className="material-symbols-outlined text-[13px]">build</span>
            {step.tool}
          </div>
          {argEntries.length > 0 ? (
            <div className="space-y-1 text-text-secondary max-h-28 overflow-y-auto custom-scrollbar pr-1">
              {argEntries.map(([k, v]) => (
                <div key={k} className="flex items-start gap-1.5">
                  <span className="text-text-tertiary shrink-0 select-none">{k}:</span>
                  <span className="break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-text-tertiary italic">No parameters provided.</div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => handleHILChoice('approve')}
            className="flex-1 py-1.5 bg-primary hover:bg-primary-hover text-on-primary rounded-md text-[10px] font-bold transition-all shadow-card flex items-center justify-center gap-1 border-0 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[13px]">check_circle</span>
            Approve
          </button>
          <button
            onClick={() => handleHILChoice('reject')}
            className="px-2.5 py-1.5 bg-elevated hover:bg-status-error-bg text-text-secondary hover:text-accent-rose rounded-md text-[10px] font-bold transition-all flex items-center justify-center gap-1 border-0 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[13px]">cancel</span>
            Reject
          </button>
          <button
            onClick={() => handleHILChoice('always_approve')}
            className="px-2 py-1.5 bg-elevated hover:bg-elevated-hover text-text-tertiary hover:text-text-primary rounded-md text-[10px] font-bold transition-all flex items-center justify-center gap-1 shrink-0 border-0 cursor-pointer"
            title="Always Approve this tool in this session"
          >
            <span className="material-symbols-outlined text-[13px]">history</span>
            Always Allow
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 border-0 bg-transparent py-1 px-0.5 shadow-none">
      {/* Row Header */}
      <div
        onClick={() => setOpen((o) => !o)}
        className="flex items-center justify-between cursor-pointer group py-1 px-1.5 rounded-lg hover:bg-bg-hover transition-colors select-none shadow-none"
      >
        {/* Left: Icon + Action Title */}
        <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
          <div className="w-4 h-4 flex items-center justify-center shrink-0 text-icon-secondary">
            {displayInfo.icon}
          </div>
          <span className="text-[11.5px] font-medium text-text-secondary group-hover:text-text-primary tracking-tight truncate">
            {displayInfo.actionTitle}
          </span>
        </div>

        {/* Right: Metadata + Status + Mini Chevron */}
        <div className="flex items-center gap-2 shrink-0">
          {displayInfo.resultMeta && (
            <span className="text-[10.5px] font-sans text-text-tertiary font-medium">
              {displayInfo.resultMeta}
            </span>
          )}

          {isActive ? (
            <Loader2 className="w-3.5 h-3.5 text-primary-bright animate-spin shrink-0" />
          ) : isFailed ? (
            <AlertCircle className="w-3.5 h-3.5 text-accent-rose shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-accent-emerald stroke-[2.5] shrink-0" />
          )}

          <span
            className="material-symbols-outlined text-[14px] text-icon-muted group-hover:text-text-primary transition-transform duration-200 shrink-0"
            style={{ transform: open ? 'rotate(180deg)' : 'none' }}
          >
            expand_more
          </span>
        </div>
      </div>

      {/* Hardware Pipeline Visualizer */}
      {isArduinoUpload && (
        <div className="mt-2 ml-2">
          <PipelineVisualizer
            source={{ icon: 'computer_arrow_up', label: 'IDE' }}
            target={{ icon: 'memory_alt', label: 'Board' }}
            status={step.status as any}
            isStreaming={isStreaming}
            centerLabels={{
              running: 'Uploading',
              complete: 'Success',
              failed: 'Failed',
            }}
          />
        </div>
      )}

      {/* Script Execution Progress Tracker */}
      {isActive && step.tool === 'run_script' && (() => {
        const subSteps = siblingSteps?.filter((s) => s.tool !== 'run_script' && s.type === 'tool') || [];
        const completedCount = subSteps.filter((s) => s.status === 'complete' || s.details?.result).length;
        const runningSubStep = subSteps.find((s) => s.status === 'running' && !s.details?.result);
        const totalStepsEstimate = Math.max(subSteps.length + 1, 6);
        const percent = Math.min((completedCount / totalStepsEstimate) * 100, 95);

        const scriptArgs = step.args as Record<string, any> | undefined;
        const scriptText = String(scriptArgs?.script || scriptArgs?.command || scriptArgs?.name || '');
        const isSourcing = scriptArgs?.pipeline === 'sourcing' || 
                           scriptText.toLowerCase().includes('sourcing') || 
                           scriptText.toLowerCase().includes('shop') ||
                           step.details?.pipeline === 'sourcing';
        const pipelineLabel = isSourcing ? 'Sourcing Pipeline' : 'Execution Pipeline';

        return (
          <div className="mt-2 w-full p-2.5 bg-card rounded-lg space-y-2 shadow-card animate-in fade-in duration-300">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="relative flex h-2 w-2 items-center justify-center">
                  <span className="inline-flex rounded-full h-2 w-2 bg-secondary-accent shadow-glow" />
                </span>
                <span className="text-[10px] font-bold text-secondary-accent uppercase tracking-widest font-sans">{pipelineLabel}</span>
              </div>
              <span className="text-[9px] text-text-tertiary font-sans font-bold">Elapsed: {elapsedSec}s</span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-text-secondary font-sans">
                <span className="truncate flex-1 pr-2 font-medium">
                  {runningSubStep ? `Executing: ${runningSubStep.tool.replace(/_/g, ' ')}` : 'Initializing sub-tools...'}
                </span>
                <span className="font-bold">{completedCount} tools run</span>
              </div>
              <div className="w-full h-1.5 bg-input rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-primary via-secondary-accent to-primary-bright rounded-full transition-all duration-500"
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>

            {subSteps.length > 0 && (
              <div className="text-[10px] text-text-tertiary leading-relaxed font-sans pl-2 border-l border-border-dim space-y-1">
                {subSteps.slice(-2).map((s, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[12px] text-accent-emerald font-bold">check_circle</span>
                    <span className="truncate flex-1 text-text-secondary">
                      {s.tool.replace(/_/g, ' ')} ({s.status || 'done'})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Expanded Detail Panel */}
      {open && !isActive && (
        <div className="mt-1.5 pt-1.5 px-1.5 border-t border-border-dim animate-in fade-in slide-in-from-top-1 duration-200 shadow-none">
          <ToolDetailContent
            step={step}
            edits={edits}
            argEntries={argEntries}
            isSearchTool={isSearchTool}
            searchSummary={searchSummary}
            contentCode={contentCode}
            extension={extension}
            resultText={resultText}
            toolDescription={toolDescription}
          />
        </div>
      )}
    </div>
  );
}
