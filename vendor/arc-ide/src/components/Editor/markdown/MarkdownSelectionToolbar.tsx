/**
 * MarkdownSelectionToolbar.tsx
 * Floating quick-action capsule appearing upon text selection in Markdown preview.
 * Strictly adheres to Universal UI Standards: 100% solid opaque background, borderless,
 * high elevation drop shadow.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../../../utils/clipboard';

interface MarkdownSelectionToolbarProps {
  x: number;
  y: number;
  text: string;
  filePath: string;
  onTagBlock: (type: string, content: string, label: string, metadata: any) => void;
  onClose: () => void;
}

export const MarkdownSelectionToolbar: React.FC<MarkdownSelectionToolbarProps> = ({
  x,
  y,
  text,
  filePath,
  onTagBlock,
  onClose,
}) => {
  return createPortal(
    <div
      data-ask-arc-popup
      className="fixed z-[99999] -translate-x-1/2 -translate-y-full animate-in zoom-in-95 fade-in duration-150 pointer-events-auto select-none"
      style={{
        left: `${x}px`,
        top: `${y - 8}px`,
      }}
    >
      <div className="flex items-center bg-card rounded-lg shadow-popup overflow-hidden text-[11px] font-semibold text-text-primary border-0">
        <button
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onTagBlock('selection', text, 'Selection', { source: 'markdown-preview', path: filePath });
            onClose();
            window.getSelection()?.removeAllRanges();
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-primary hover:text-on-primary transition-colors border-0 cursor-pointer bg-transparent text-text-primary"
        >
          <span className="material-symbols-outlined text-[14px] text-sky-400">auto_awesome</span>
          <span>Ask Arc</span>
        </button>
        <div className="w-[1px] h-3.5 bg-border-dim" />
        <button
          onMouseDown={async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await copyToClipboard(text);
            onClose();
            window.getSelection()?.removeAllRanges();
          }}
          className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-bg-hover transition-colors text-icon-secondary hover:text-text-primary border-0 cursor-pointer bg-transparent"
          data-tooltip="Copy"
        >
          <span className="material-symbols-outlined text-[14px]">content_copy</span>
        </button>
      </div>
      <div className="absolute top-full left-1/2 -translate-x-1/2 border-x-[5px] border-x-transparent border-t-[5px] border-t-[var(--bg-card)]" />
    </div>,
    document.body
  );
};
