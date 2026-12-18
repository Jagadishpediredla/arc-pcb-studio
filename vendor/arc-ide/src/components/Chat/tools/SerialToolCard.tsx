/**
 * SerialToolCard.tsx
 * Real-time hardware serial communications card with live ticker,
 * duration progress bar, and captured telemetry inspector.
 */

import React, { useState, useEffect } from 'react';
import { AgentStep } from '../../../types';
import { formatToolResult } from './toolFormatUtils';

export function cleanSerialOutput(raw: string): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^\[Port:\s*[^\]]+Baud:\s*[^\]]+\]\r?\n?/i, '');

  const dataIndex = cleaned.indexOf('data:\n');
  if (dataIndex !== -1) {
    return cleaned.substring(dataIndex + 6);
  }
  if (cleaned.includes('data:(none')) {
    return '(No output captured)';
  }
  if (cleaned.includes('auto_saved:true')) {
    const fileMatch = cleaned.match(/file:([^\s|]+)/);
    const linesMatch = cleaned.match(/lines:(\d+)/);
    const sizeMatch = cleaned.match(/size:([^\s|]+)/);
    const file = fileMatch ? fileMatch[1] : 'temp file';
    const lines = linesMatch ? linesMatch[1] : '0';
    const size = sizeMatch ? sizeMatch[1] : '0b';
    return `Successfully captured ${lines} lines (${size}) and saved to:\n${file}`;
  }
  if (cleaned.includes('mode:created') || cleaned.includes('mode:appended')) {
    const fileMatch = cleaned.match(/file:([^\s|]+)/);
    const linesMatch = cleaned.match(/lines:(\d+)/);
    const sizeMatch = cleaned.match(/size:([^\s|]+)/);
    const mode = cleaned.includes('mode:created') ? 'Created' : 'Appended to';
    const file = fileMatch ? fileMatch[1] : 'file';
    const lines = linesMatch ? linesMatch[1] : '0';
    const size = sizeMatch ? sizeMatch[1] : '0b';
    return `${mode} file and wrote ${lines} lines (${size}):\n${file}`;
  }
  return cleaned;
}

export function SerialToolCard({ step, isStreaming }: { step: AgentStep; isStreaming: boolean }) {
  const args = step.details?.args || {};
  const status = step.status;
  const action = String(args.action || '').toLowerCase();
  const port = args.port || 'Auto Detect';
  const baud = args.baud_rate || args.baudRate || args.baud || 'Auto';
  const data = args.data || '';
  const result = step.details?.result;
  const error = step.details?.error || (step as any).error;

  const durationMs = Number(args.duration_ms || args.duration || (action === 'read' ? 5000 : 3000));
  const [elapsed, setElapsed] = useState(0);

  const isRunning = isStreaming && status === 'running';
  const isComplete = status === 'complete' || (status === 'running' && !isStreaming && result !== undefined) || (status !== 'failed' && status !== 'running' && result !== undefined);
  const isFailed = status === 'failed' || (status === 'running' && !isStreaming && result === undefined) || !!error;

  useEffect(() => {
    if (isRunning && (action === 'read' || action === 'write_read')) {
      const startTime = Date.now();
      const interval = setInterval(() => {
        setElapsed(Math.min(durationMs, Date.now() - startTime));
      }, 50);
      return () => clearInterval(interval);
    }
  }, [isRunning, action, durationMs]);

  const progressPercent = Math.min(100, (elapsed / durationMs) * 100);

  let statusIcon = 'settings_ethernet';
  let statusColor = 'text-violet-400';
  let cardBg = 'bg-card';

  if (isRunning) {
    statusIcon = 'sync';
    statusColor = 'text-blue-400 animate-spin';
    cardBg = 'bg-card';
  } else if (isComplete) {
    statusIcon = 'check_circle';
    statusColor = 'text-emerald-400';
    cardBg = 'bg-card';
  } else if (isFailed) {
    statusIcon = 'error';
    statusColor = 'text-red-400';
    cardBg = 'bg-card';
  }

  const formatActionName = (act: string) => {
    if (act === 'read') return 'Serial Read';
    if (act === 'write') return 'Serial Write';
    if (act === 'write_read') return 'Serial Write & Read';
    return 'Serial Monitor';
  };

  return (
    <div className={`my-2 p-3.5 rounded-xl ${cardBg} shadow-card transition-all duration-300 animate-in fade-in`}>
      {/* Header row */}
      <div className="flex items-center justify-between gap-3 mb-2.5">
        <div className="flex items-center gap-2">
          <span className={`material-symbols-outlined text-[16px] ${statusColor}`}>
            {statusIcon}
          </span>
          <div>
            <div className="text-[11px] font-bold text-text-primary tracking-wide uppercase">
              {formatActionName(action)}
            </div>
            <div className="text-[9px] text-text-tertiary mt-px">
              Port: <span className="text-text-secondary font-sans">{port}</span> | Baud: <span className="text-text-secondary font-sans">{baud}</span>
              {(action === 'read' || action === 'write_read') && (
                <> | Window: <span className="text-text-secondary font-sans">{(durationMs / 1000).toFixed(durationMs % 1000 === 0 ? 0 : 1)}s</span></>
              )}
            </div>
          </div>
        </div>

        <span className={`text-[9px] px-2 py-0.5 rounded font-bold uppercase tracking-wider shrink-0
          ${isRunning ? 'bg-blue-500/20 text-blue-300' : ''}
          ${isComplete ? 'bg-emerald-500/20 text-emerald-300' : ''}
          ${isFailed ? 'bg-red-500/20 text-red-300' : ''}
        `}>
          {status}
        </span>
      </div>

      {/* Running State */}
      {isRunning && (
        <div className="space-y-2 mt-2">
          <div className="text-[11px] text-text-secondary flex items-center gap-2 pl-1 font-medium">
            <span className="material-symbols-outlined text-[13px] text-blue-400 animate-pulse">
              sensors
            </span>
            {action === 'write' ? 'Sending command to hardware...' : 'Collecting live telemetry data...'}
          </div>

          {(action === 'write' || action === 'write_read') && data && (
            <div className="p-2 bg-panel rounded-lg font-sans text-[10px] leading-relaxed text-blue-200/95 flex items-center gap-1.5 pl-2.5">
              <span className="text-text-tertiary select-none text-[9px] uppercase font-bold shrink-0">CMD:</span>
              <span className="break-all">{data}</span>
            </div>
          )}

          {(action === 'read' || action === 'write_read') && (
            <div className="space-y-1.5 pl-1.5">
              <div className="flex items-center justify-between text-[9px] text-text-tertiary font-sans">
                <span>Elapsed: {Math.round(elapsed)}ms</span>
                <span>Total Window: {durationMs}ms</span>
              </div>
              <div className="w-full h-1.5 bg-panel rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 to-indigo-500 rounded-full transition-all duration-75"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Complete State */}
      {isComplete && (
        <div className="space-y-2 mt-2.5">
          {(action === 'write' || action === 'write_read') && data && (
            <div className="p-2 bg-panel rounded-lg font-sans text-[10px] leading-relaxed text-violet-300/90 flex items-center gap-2 pl-2.5">
              <span className="material-symbols-outlined text-[12px] text-violet-400 shrink-0">output</span>
              <span className="text-text-tertiary select-none text-[9px] uppercase font-bold shrink-0">Sent:</span>
              <span className="break-all">{data}</span>
            </div>
          )}

          {(action === 'read' || action === 'write_read') && result && (
            <div className="flex flex-col rounded-lg overflow-hidden bg-panel shadow-lg">
              <div className="flex items-center justify-between px-3 py-1.5 bg-white/[0.02]">
                <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wider font-bold text-text-tertiary font-sans">
                  <span className="material-symbols-outlined text-[13px] text-violet-400">receipt_long</span>
                  Captured Telemetry
                </div>
              </div>
              <div className="max-h-40 overflow-y-auto custom-scrollbar p-2.5">
                <pre className="text-[10px] text-violet-200/90 font-sans whitespace-pre-wrap break-words m-0 leading-relaxed font-medium">
                  {cleanSerialOutput(formatToolResult(result))}
                </pre>
              </div>
            </div>
          )}

          {action === 'write' && (
            <div className="text-[10px] text-emerald-400 flex items-center gap-1.5 pl-1">
              <span className="material-symbols-outlined text-[13px]">check_circle</span>
              Command written successfully.
            </div>
          )}
        </div>
      )}

      {/* Failed State */}
      {isFailed && (
        <div className="space-y-2 mt-2">
          <div className="p-2.5 bg-red-500/10 rounded-lg text-[10.5px] text-red-200/90 font-sans leading-relaxed pl-3 flex items-start gap-2">
            <span className="material-symbols-outlined text-[13px] text-red-400 shrink-0 mt-0.5">warning</span>
            <div className="break-words w-full">
              <div className="font-bold text-red-400 text-[9px] uppercase mb-1">Execution Failed</div>
              {error || 'An unknown error occurred during serial execution.'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
