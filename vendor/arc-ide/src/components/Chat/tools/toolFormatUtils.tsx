/**
 * toolFormatUtils.tsx
 * Formatting helpers, syntax highlighters, and label builders for InlineToolGroup.
 */

import React from 'react';
import hljs from 'highlight.js';
import 'highlight.js/styles/github-dark.css';
import { AgentStep } from '../../../types';
import { TOOL_DISPLAY } from '../ProgressStepList';
import { dispatchAppAction, APP_ACTIONS } from '../../../services/appActions';

// ── Code Syntax Highlighting Component ──────────────────────────────────────

export function HighlightedCode({ code, language }: { code: string; language?: string }) {
  const highlighted = React.useMemo(() => {
    try {
      const validLang = language && hljs.getLanguage(language) ? language : undefined;
      if (validLang) {
        return hljs.highlight(code, { language: validLang }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return code
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  }, [code, language]);

  return (
    <div className="bg-panel rounded-lg overflow-hidden my-1.5 group/code relative w-full min-w-0 max-w-full">
      <div className="absolute top-2 right-3 text-[9px] uppercase tracking-widest text-text-tertiary font-bold group-hover/code:text-text-secondary transition-colors pointer-events-none">
        {language || 'code'}
      </div>
      <div className="max-h-[300px] overflow-auto custom-scrollbar p-3 pt-4">
        <pre className="m-0 overflow-x-auto custom-scrollbar">
          <code
            className={`!bg-transparent hljs text-[11px] font-sans leading-relaxed whitespace-pre-wrap break-all${language ? ` language-${language}` : ''}`} style={{ background: "transparent", backgroundColor: "transparent" }}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        </pre>
      </div>
    </div>
  );
}

// ── Result Text Parser ──────────────────────────────────────────────────────

export function formatToolResult(result: any): string {
  if (!result) return '';
  let parsed = result;

  let parseAttempts = 0;
  while (typeof parsed === 'string' && parseAttempts < 5) {
    const trimmed = parsed.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        parsed = JSON.parse(trimmed);
        parseAttempts++;
      } catch {
        try {
          const sanitized = trimmed
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(/\t/g, '\\t');
          parsed = JSON.parse(sanitized);
          parseAttempts++;
        } catch {
          break;
        }
      }
    } else {
      break;
    }
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (typeof parsed.content === 'string') return parsed.content;
    if (typeof parsed.result === 'string') return parsed.result;
    if (typeof parsed.message === 'string') return parsed.message;
  }
  if (typeof parsed === 'string') return parsed;
  return JSON.stringify(parsed, null, 2);
}

// ── Terminal Result Viewer ──────────────────────────────────────────────────

export function TerminalResult({ resultText }: { resultText: string }) {
  return (
    <div className="flex flex-col rounded-lg overflow-hidden bg-panel mt-2 shadow-none border-none w-full min-w-0 max-w-full">
      <div className="flex items-center justify-between px-3 py-2 bg-white/[0.03]">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider font-bold text-text-tertiary">
          <span className="material-symbols-outlined text-[14px]">terminal</span>
          Terminal Output
        </div>
        <button
          onClick={() => dispatchAppAction(APP_ACTIONS.TOGGLE_TERMINAL)}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded-md hover:bg-white/10 text-[10px] text-text-tertiary hover:text-white transition-all border-0 bg-transparent cursor-pointer"
        >
          <span className="material-symbols-outlined text-[13px]">open_in_new</span>
          IDE Terminal
        </button>
      </div>
      <div className="max-h-52 overflow-y-auto custom-scrollbar bg-panel p-3">
        <pre className="text-[11px] text-violet-200/90 font-mono whitespace-pre-wrap break-all m-0 leading-relaxed font-medium">
          {resultText}
        </pre>
      </div>
    </div>
  );
}

// ── Icon and Line Count Helpers ─────────────────────────────────────────────

export function getFileIcon(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'md': return 'markdown';
    case 'ino': return 'developer_board';
    case 'c':
    case 'cpp':
    case 'h':
    case 'hpp': return 'code';
    case 'go': return 'terminal';
    case 'py': return 'settings_b_roll';
    case 'js':
    case 'ts':
    case 'jsx':
    case 'tsx': return 'javascript';
    case 'json': return 'data_object';
    case 'html': return 'html';
    case 'css': return 'css';
    default: return 'description';
  }
}

export function getLineCount(content: any): number {
  if (typeof content !== 'string') return 0;
  const lines = content.split('\n').filter((l) => l.trim().length > 0);
  return lines.length;
}

export const SKIP_KEYS = new Set([
  'explanation', 'description', 'reason', 'reasoning', 'message', 'content',
  'ReplacementContent', 'targetContent', 'TargetContent', 'TargetFile',
  'ReplacementChunks', 'edits', 'old_string', 'new_string', 'old_str', 'new_str',
]);

/**
 * Builds a clean human-readable label for a tool step, e.g. "Library Manager · install · ArduinoJson"
 */
export function buildToolLabel(step: AgentStep): React.ReactNode {
  const config = TOOL_DISPLAY[step.tool || ''] || { verb: 'Running', pastVerb: 'Ran' };
  const args = step.details?.args || {};
  const verb = config.pastVerb || 'Ran';

  const handleFileClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('app-action-open_file', { detail: { path } }));
  };

  const explicitTitle = args.title || args.toolAction || args.toolSummary || (step.title && step.title !== step.tool ? step.title : undefined);
  if (explicitTitle && typeof explicitTitle === 'string' && explicitTitle.trim().length > 0) {
    const fullPath = args.path || args.file_path || args.filename || args.TargetFile || args.AbsolutePath || '';
    const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : '';
    const fileIcon = fname ? getFileIcon(fname) : '';
    const titleText = explicitTitle.trim();

    let fileSuffix = null;
    if (fname && !titleText.includes(fname)) {
      fileSuffix = (
        <span
          onClick={(e) => handleFileClick(e, String(fullPath))}
          className="text-sky-300/90 font-sans text-[11px] hover:underline cursor-pointer flex items-center gap-1 ml-1"
        >
          {fileIcon && <span className="material-symbols-outlined text-[13px] opacity-70">{fileIcon}</span>}
          {fname}
        </span>
      );
    }

    return (
      <span className="flex items-center gap-1.5 font-medium text-text-primary">
        <span>{titleText}</span>
        {fileSuffix}
      </span>
    );
  }

  // Edit file special presentation
  if (step.tool === 'edit_file') {
    const fullPath = args.path || args.file_path || args.filename || args.TargetFile || '';
    const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : '';
    const fileIcon = getFileIcon(fname);

    let added = 0;
    let removed = 0;

    if (args.edits && Array.isArray(args.edits)) {
      args.edits.forEach((e: any) => {
        added += getLineCount(e.new_str);
        removed += getLineCount(e.old_str);
      });
    } else if (args.old_string || args.new_string) {
      added = getLineCount(args.new_string);
      removed = getLineCount(args.old_string);
    } else if (args.ReplacementChunks && Array.isArray(args.ReplacementChunks)) {
      args.ReplacementChunks.forEach((chunk: any) => {
        added += getLineCount(chunk.ReplacementContent);
        removed += getLineCount(chunk.TargetContent);
      });
    } else {
      added = getLineCount(args.ReplacementContent || args.content);
      removed = getLineCount(args.TargetContent || args.old_str);
    }

    let iconColor = 'text-blue-400';
    if (fname.endsWith('.ts') || fname.endsWith('.tsx') || fname.endsWith('.ino')) iconColor = 'text-blue-400';
    else if (fname.endsWith('.js') || fname.endsWith('.jsx')) iconColor = 'text-teal-400';
    else if (fname.endsWith('.go')) iconColor = 'text-cyan-400';
    else if (fname.endsWith('.py')) iconColor = 'text-emerald-400';
    else if (fname.endsWith('.md')) iconColor = 'text-white/60';

    return (
      <span className="flex items-center gap-2">
        <span className="text-text-secondary font-medium">Edited</span>
        <span className={`material-symbols-outlined text-[16px] ${iconColor} opacity-90`}>{fileIcon}</span>
        <span
          onClick={(e) => handleFileClick(e, String(fullPath))}
          className="text-sky-300 font-bold hover:underline cursor-pointer transition-colors hover:text-sky-100"
        >
          {fname}
        </span>
        <span className="ml-4 flex items-center gap-2 font-sans text-[11px] font-bold">
          {added > 0 && <span className="text-emerald-400">+{added}</span>}
          {removed > 0 && <span className="text-red-500">-{removed}</span>}
        </span>
      </span>
    );
  }

  if (step.tool === 'manage_arduino_library') {
    const action = args.action ? String(args.action) : '';
    const name = args.name ? String(args.name) : (args.query ? String(args.query) : '');
    const parts = ['Library Manager', action, name].filter(Boolean);
    return <span className="flex items-center gap-1.5">{parts.join(' · ')}</span>;
  }

  if (['manage_arduino_sketch', 'compile_sketch', 'compile_arduino_sketch', 'upload_sketch', 'upload_arduino_sketch'].includes(step.tool || '')) {
    const action = args.action ? String(args.action) : (String(step.tool).includes('upload') ? 'upload' : 'compile');
    return <span className="flex items-center gap-1.5">{['Sketch Manager', action].filter(Boolean).join(' · ')}</span>;
  }

  if (['read_file', 'write_file', 'view_file'].includes(step.tool || '')) {
    const fullPath = args.path || args.file_path || args.filename || args.TargetFile || args.AbsolutePath || args.file || '';
    const fname = fullPath ? String(fullPath).split(/[\\/]/).pop() : '';
    const fileIcon = getFileIcon(fname);

    let rangeDisplay = null;
    if (step.tool === 'read_file' || step.tool === 'view_file') {
      const start = args.start_line || args.offset || args.StartLine;
      const end = args.end_line || (args.offset && args.limit ? (args.offset + args.limit - 1) : undefined) || args.EndLine;
      if (start) {
        rangeDisplay = <span className="text-text-tertiary ml-1.5 font-normal">({start}-{end})</span>;
      } else {
        const result = step.details?.result;
        const resultText = formatToolResult(result);
        if (resultText) {
          const count = getLineCount(resultText);
          rangeDisplay = <span className="text-text-tertiary ml-1.5 font-normal">({count} lines)</span>;
        } else if (args.lines || args.limit || args.limit_lines) {
          const limitVal = args.lines || args.limit || args.limit_lines;
          rangeDisplay = <span className="text-text-tertiary ml-1.5 font-normal">({limitVal} lines requested)</span>;
        } else {
          rangeDisplay = <span className="text-text-tertiary ml-1.5 font-normal">(full file)</span>;
        }
      }
    }

    let lineBadge = null;
    if (step.tool === 'write_file') {
      const count = getLineCount(args.content);
      if (count > 0) {
        lineBadge = (
          <span className="ml-4 font-sans flex items-center">
            <span className="text-text-secondary">+</span>
            <span className="text-violet-400/90 ml-0.5">{count}</span>
          </span>
        );
      }
    }

    return (
      <span className="flex items-center">
        <span className="text-text-secondary mr-1.5 whitespace-nowrap">{verb === 'Created' ? 'Created' : verb}</span>
        <span
          onClick={(e) => handleFileClick(e, String(fullPath))}
          className="text-sky-300 font-bold hover:underline cursor-pointer transition-colors hover:text-sky-100 flex items-center gap-1.5"
        >
          {fname || 'file'}
          <span className="material-symbols-outlined text-[14px] opacity-60 no-underline">{fileIcon}</span>
        </span>
        {rangeDisplay}
        {lineBadge}
      </span>
    );
  }

  if (step.tool === 'run_terminal_command') {
    const cmd = args.command ? String(args.command).slice(0, 30) : '';
    return <span className="flex items-center gap-1.5">Terminal · <span className="text-violet-300/70 font-sans">"{cmd}"</span></span>;
  }

  if (['explore_codebase', 'rag_search'].includes(step.tool || '')) {
    const q = args.query || args.pattern || '';
    const slicedQ = q ? `"${String(q).slice(0, 35)}${String(q).length > 35 ? '...' : ''}"` : 'codebase';
    return (
      <span className="flex items-center gap-1.5">
        <span className="text-text-secondary font-medium">Searched</span>
        <span className="text-violet-300/70 font-sans italic"> {slicedQ} </span>
      </span>
    );
  }

  return <span className="flex items-center">{step.title || step.tool || 'Tool'}</span>;
}
