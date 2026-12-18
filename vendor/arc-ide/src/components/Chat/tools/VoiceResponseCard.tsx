/**
 * VoiceResponseCard.tsx
 * Standalone borderless quote card for individual Echo voice responses.
 */

import React from 'react';
import { AgentStep } from '../../../types';
import { extractVoiceStepArgs } from './voiceStepUtils';

export function VoiceResponseCard({ step, isStreaming }: { step: AgentStep; isStreaming: boolean }) {
  const { message } = extractVoiceStepArgs(step);
  const isRunning = isStreaming && step.status === 'running' && !step.details?.result;

  return (
    <div className="my-1.5 px-3 py-2.5 rounded-xl bg-card border-0 shadow-[0_6px_18px_rgba(0,0,0,0.4)] animate-in fade-in">
      <div className="flex items-start gap-2.5">
        <div className="w-6 h-6 mt-0.5 rounded-lg bg-elevated flex items-center justify-center text-text-primary shrink-0">
          <span className="material-symbols-outlined text-[14px]">
            {isRunning ? 'graphic_eq' : 'record_voice_over'}
          </span>
        </div>

        <p className="flex-1 min-w-0 text-[13px] text-text-primary leading-relaxed font-normal font-sans not-italic break-words">
          &ldquo;{message || (isRunning ? 'Speaking...' : 'Voice response')}&rdquo;
        </p>
      </div>
    </div>
  );
}
