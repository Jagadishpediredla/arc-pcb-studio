import React from 'react';
import { AgentStep } from '../../../types';
import { HighlightedCode, TerminalResult } from './toolFormatUtils';

export interface ToolDetailContentProps {
  step: AgentStep;
  edits?: Array<{ old: string; new: string }>;
  argEntries?: Array<[string, any]>;
  isSearchTool?: boolean;
  searchSummary?: string;
  contentCode?: any;
  extension?: string;
  resultText?: string;
  toolDescription?: string;
}

export function ToolDetailContent({
  step,
  edits = [],
  argEntries = [],
  isSearchTool = false,
  searchSummary = '',
  contentCode,
  extension = 'plaintext',
  resultText = '',
  toolDescription = '',
}: ToolDetailContentProps) {
  return (
    <div className="space-y-3 w-full min-w-0">
      {toolDescription && (
        <div className="text-[11.5px] leading-relaxed text-text-secondary whitespace-pre-wrap break-words font-medium italic border-l-2 border-border-dim pl-2.5">
          "{toolDescription}"
        </div>
      )}

      {edits.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[13px]">diff</span>
            Logic Modifications
          </div>
          <div className="space-y-2 pl-2 border-l border-border-dim">
            {edits.map((edit, idx) => (
              <div key={idx} className="space-y-1">
                <div className="text-[9px] text-accent-rose uppercase font-bold">Original</div>
                <HighlightedCode code={edit.old} language={extension} />
                <div className="text-[9px] text-accent-emerald uppercase font-bold mt-1">Replacement</div>
                <HighlightedCode code={edit.new} language={extension} />
              </div>
            ))}
          </div>
        </div>
      )}

      {argEntries.length > 0 && (
        <div className="space-y-1">
          <div className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[13px]">settings</span>
            Parameters
          </div>
          <div className="space-y-1 pl-2 border-l border-border-dim">
            {argEntries.map(([k, v]) => (
              <div key={k} className="flex items-start gap-2 text-[11px] leading-relaxed">
                <span className="text-text-tertiary shrink-0 min-w-[65px] font-sans">{k}:</span>
                <span className="text-text-secondary font-sans break-all">
                  {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isSearchTool && searchSummary && (
        <div className="space-y-1">
          <div className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[13px]">search_check</span>
            Search Results
          </div>
          <div className="text-[11px] text-text-secondary font-sans italic pl-2 border-l border-border-dim">
            {searchSummary}
          </div>
        </div>
      )}

      {contentCode && !['edit_file', 'explore_codebase', 'rag_search'].includes(step.tool || '') && (
        <div className="space-y-1">
          <div className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[13px]">code</span>
            Content Payload
          </div>
          <HighlightedCode code={String(contentCode)} language={extension === 'ino' ? 'cpp' : extension} />
        </div>
      )}

      {resultText && !isSearchTool && (
        <div className="space-y-1">
          <div className="text-[9px] uppercase tracking-wider text-text-tertiary font-bold flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[13px]">output</span>
            Execution Result
          </div>
          {step.tool === 'run_terminal_command' ? (
            <TerminalResult resultText={resultText} />
          ) : (
            <HighlightedCode code={resultText} language={resultText.trim().startsWith('{') ? 'json' : 'plaintext'} />
          )}
        </div>
      )}

      {argEntries.length === 0 && !resultText && !contentCode && edits.length === 0 && (
        <div className="text-[10.5px] text-text-tertiary italic">No technical details recorded for this step.</div>
      )}
    </div>
  );
}
