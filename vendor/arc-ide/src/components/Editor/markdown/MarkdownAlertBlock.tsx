/**
 * MarkdownAlertBlock.tsx
 * GitHub-style alerts and blockquotes rendering for Markdown preview.
 * Borderless, solid opaque background (#161B24), elevated drop shadow.
 */

import React from 'react';
import {
  extractText,
  cleanAlertChildren,
  getRawContent,
  ALERT_TAG_REGEX,
} from './markdownAstUtils';

interface MarkdownAlertBlockProps {
  children: any;
  node: any;
  content: string;
  handleTagBlock: (type: string, blockContent: string, label: string, metadata: any) => void;
}

const ALERT_CONFIG: Record<string, { icon: string; bg: string; text: string; label: string; iconColor: string }> = {
  NOTE: { icon: 'info', bg: 'bg-card', text: 'text-text-primary', label: 'NOTE', iconColor: 'text-sky-400' },
  INFO: { icon: 'info', bg: 'bg-card', text: 'text-text-primary', label: 'INFO', iconColor: 'text-sky-400' },
  BOX: { icon: 'dashboard', bg: 'bg-card', text: 'text-text-primary', label: 'OVERVIEW', iconColor: 'text-text-secondary' },
  TIP: { icon: 'lightbulb', bg: 'bg-card', text: 'text-emerald-400', label: 'TIP', iconColor: 'text-emerald-400' },
  IMPORTANT: { icon: 'priority_high', bg: 'bg-card', text: 'text-amber-400', label: 'IMPORTANT', iconColor: 'text-amber-400' },
  WARNING: { icon: 'warning', bg: 'bg-card', text: 'text-amber-400', label: 'WARNING', iconColor: 'text-amber-400' },
  CAUTION: { icon: 'shield', bg: 'bg-card', text: 'text-rose-400', label: 'CAUTION', iconColor: 'text-rose-400' },
};

export const MarkdownAlertBlock: React.FC<MarkdownAlertBlockProps> = ({
  children,
  node,
  content,
  handleTagBlock,
}) => {
  const childrenArray = React.Children.toArray(children);

  // Find the first child that actually contains text to check for alert tag
  let targetIdx = -1;
  let match: RegExpMatchArray | null = null;

  for (let idx = 0; idx < childrenArray.length; idx++) {
    const text = extractText(childrenArray[idx]).trim();
    if (!text) continue;
    const m = text.match(ALERT_TAG_REGEX);
    if (m) {
      match = m;
      targetIdx = idx;
      break;
    }
  }

  if (match && targetIdx !== -1) {
    const type = match[1].toUpperCase();
    const cfg = ALERT_CONFIG[type] || ALERT_CONFIG.NOTE;

    const cleanedChildren = childrenArray.map((child, idx) => {
      if (idx === targetIdx) {
        return cleanAlertChildren(child);
      }
      return child;
    });

    return (
      <div className={`my-3 rounded-xl border-0 ${cfg.bg} px-4 py-3 group relative shadow-card select-text`}>
        <div className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            onClick={() => {
              const raw = getRawContent(node, content);
              handleTagBlock('text', raw, `Alert: ${type}`, {
                lineStart: node?.position?.start?.line,
                lineEnd: node?.position?.end?.line,
              });
            }}
            className="flex items-center justify-center w-6 h-6 text-icon-muted hover:text-text-primary transition-all border-0 bg-transparent cursor-pointer"
            data-tooltip="Tag Alert to Chat"
          >
            <span className="material-symbols-outlined text-[15px]">add_comment</span>
          </button>
        </div>
        <div className={`mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.16em] ${cfg.text}`}>
          <span className={`material-symbols-outlined text-[16px] ${cfg.iconColor}`}>{cfg.icon}</span>
          <span>{cfg.label}</span>
        </div>
        <div className="leading-[1.6] text-text-primary text-[13px] not-italic space-y-1">
          {cleanedChildren}
        </div>
      </div>
    );
  }

  return (
    <blockquote className="group relative border-0 bg-card px-4 py-3 my-3 rounded-xl text-text-secondary shadow-card overflow-hidden select-text">
      <div className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={() => {
            const raw = getRawContent(node, content);
            handleTagBlock('chat', raw, 'Quote', {
              lineStart: node?.position?.start?.line,
              lineEnd: node?.position?.end?.line,
            });
          }}
          className="flex items-center justify-center w-7 h-7 text-icon-muted hover:text-text-primary transition-all border-0 bg-transparent cursor-pointer"
          data-tooltip="Tag Quote to Chat"
        >
          <span className="material-symbols-outlined text-[16px]">add_comment</span>
        </button>
      </div>
      <div className="leading-[1.6] text-[13px] italic">{children}</div>
    </blockquote>
  );
};
