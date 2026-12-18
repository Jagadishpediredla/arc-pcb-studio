/**
 * UiNavActionButton.tsx — Borderless Dark Action Card for <ui-nav> / <arc-nav> Tags
 *
 * Parses JSON or attribute payloads inside <ui-nav>...</ui-nav> and renders a clean,
 * clickable navigation card showing target label, exact UI location breadcrumb, and
 * optional file path — automatically opening the Command Panel and highlighting the control.
 */

import React, { useMemo, useState } from 'react';
import {
  ArcUiNavCommand,
  executeArcUiNavCommand,
  normalizeArcUiNavCommand,
} from '../../../services/tools/executor/mcp/uiNavCommandBridge';

interface UiNavActionButtonProps {
  raw: string;
  className?: string;
}

function parseUiNavTag(raw: string): ArcUiNavCommand & { icon?: string } {
  const attrs: Record<string, string> = {};
  const openTagMatch = raw.match(/^<\s*(?:ui|arc)[\-_]?nav(?:\s+([^>]*))?>/i);
  if (openTagMatch?.[1]) {
    const attrRegex = /([a-zA-Z0-9_-]+)=["']([^"']*)["']/g;
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(openTagMatch[1])) !== null) {
      attrs[m[1].toLowerCase()] = m[2];
    }
  }

  const inner = raw
    .replace(/^<\s*(?:ui|arc)[\-_]?nav(?:\s+[^>]*)?>/i, '')
    .replace(/<\/\s*(?:ui|arc)[\-_]?nav\s*>$/i, '')
    .trim();

  let jsonPayload: Record<string, any> = {};
  if (inner.startsWith('{')) {
    try {
      jsonPayload = JSON.parse(inner);
    } catch {}
  } else if (inner) {
    jsonPayload = { label: inner };
  }

  const merged: Record<string, any> = {
    ...(attrs.target ? { target: attrs.target } : {}),
    ...(attrs.tile || attrs.tileid ? { tileId: attrs.tile || attrs.tileid } : {}),
    ...(attrs.pane || attrs.pane_id ? { pane_id: attrs.pane || attrs.pane_id } : {}),
    ...(attrs.tab ? { tab: attrs.tab } : {}),
    ...(attrs.file || attrs.open_file ? { open_file: attrs.file || attrs.open_file } : {}),
    ...(attrs.line ? { line: Number(attrs.line) } : {}),
    ...(attrs.selector ? { selector: attrs.selector } : {}),
    ...(attrs.label ? { label: attrs.label } : {}),
    ...(attrs.location ? { location: attrs.location } : {}),
    ...(attrs.action ? { action: attrs.action } : {}),
    ...(attrs.icon ? { icon: attrs.icon } : {}),
    ...jsonPayload,
  };

  return {
    ...normalizeArcUiNavCommand(merged),
    icon: merged.icon,
  };
}

export const UiNavActionButton: React.FC<UiNavActionButtonProps> = ({ raw, className = '' }) => {
  const cmd = useMemo(() => parseUiNavTag(raw), [raw]);
  const [activated, setActivated] = useState(false);

  const label = cmd.label || cmd.open_file?.split(/[\\/]/).pop() || cmd.target || 'Open Control';
  const location = cmd.location || [cmd.tileId || cmd.target, cmd.tab].filter(Boolean).join(' > ');
  const fileTag = cmd.open_file
    ? `${cmd.open_file}${cmd.line ? `:${cmd.line}` : ''}`
    : undefined;
  const iconName = cmd.icon || (cmd.open_file ? 'code_blocks' : cmd.execute ? 'play_arrow' : 'near_me');

  const handleClick = async () => {
    setActivated(true);
    await executeArcUiNavCommand(cmd);
    setTimeout(() => setActivated(false), 1600);
  };

  return (
    <div className={`my-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border-0 bg-card px-3.5 py-2.5 shadow-[0_6px_20px_rgba(0,0,0,0.42)] ${className}`}>
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-sky-400">
          <span className="material-symbols-outlined text-[16px]">{iconName}</span>
        </span>
        <div className="flex flex-col min-w-0">
          <span className="text-[13px] font-semibold text-white truncate">{label}</span>
          {(location || fileTag) && (
            <span className="text-[11px] text-text-secondary truncate">
              {[location, fileTag].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={handleClick}
        className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border-0 bg-elevated hover:bg-elevated-hover px-3 py-1.5 text-[12px] font-semibold text-text-primary transition-all cursor-pointer shadow-sm"
      >
        <span className="material-symbols-outlined text-[14px]">
          {activated ? 'check' : 'open_in_new'}
        </span>
        <span>{activated ? 'Opened' : cmd.execute ? 'Run' : 'Locate'}</span>
      </button>
    </div>
  );
};

export default UiNavActionButton;
