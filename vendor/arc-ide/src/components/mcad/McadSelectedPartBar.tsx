import React, { useEffect, useRef, useState } from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
import type { McadPartMeta } from './mcadMeshBatcher';
import { mentionMcadPartToArc } from './mcadMentionHelper';

export interface McadHoverTagProps {
  part: McadPartMeta;
  x: number;
  y: number;
  containerWidth?: number;
}

export const McadHoverTag: React.FC<McadHoverTagProps> = ({ part, x, y, containerWidth }) => {
  const maxLeft = Math.max(12, (containerWidth || 1200) - 220);
  return (
    <div
      className="absolute z-30 pointer-events-none bg-card rounded-lg px-2.5 py-1.5 flex items-center gap-2 select-none border-0"
      style={{
        left: `${Math.max(12, Math.min(x, maxLeft))}px`,
        top: `${Math.max(12, y - 40)}px`,
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
      }}
    >
      <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" />
      <span className="text-[11px] font-semibold text-white truncate max-w-[200px]">{part.name}</span>
    </div>
  );
};

export interface McadSelectedPartBarProps {
  part: McadPartMeta;
  modelUrl?: string | null;
  assemblyDimensions?: { x: number; y: number; z: number } | null;
  spotlightActive: boolean;
  isHidden: boolean;
  onToggleSpotlight: () => void;
  onToggleVisibility: () => void;
  onClear: () => void;
}

/**
 * Floating top-left action capsule when a 3D CAD part is selected.
 * Clean, borderless opaque dark card with immediate Isolate, Hide, Mention-to-Arc, and Clear actions.
 */
export const McadSelectedPartBar: React.FC<McadSelectedPartBarProps> = ({
  part,
  modelUrl,
  assemblyDimensions,
  spotlightActive,
  isHidden,
  onToggleSpotlight,
  onToggleVisibility,
  onClear,
}) => {
  return (
    <div
      className="bg-card rounded-xl p-1 flex items-center gap-1 text-xs select-none border-0"
      style={{ boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)' }}
    >
      <InlineTooltip label={spotlightActive ? 'Exit Isolate (Esc)' : 'Isolate Part'} side="bottom">
        <button
          type="button"
          onClick={onToggleSpotlight}
          className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer border-0 ${
            spotlightActive
              ? 'bg-[#2563EB] text-white'
              : 'bg-elevated text-[#CBD5E1] hover:text-white hover:bg-[#262E3D]'
          }`}
        >
          <span className="material-symbols-outlined text-[15px]">center_focus_strong</span>
        </button>
      </InlineTooltip>

      <div className="px-2 flex items-center min-w-0 max-w-[190px]">
        <span className="text-[11px] font-semibold text-white truncate leading-tight" title={part.name}>
          {part.name}
        </span>
      </div>

      <InlineTooltip label={isHidden ? 'Show Part (H)' : 'Hide Part (H)'} side="bottom">
        <button
          type="button"
          onClick={onToggleVisibility}
          className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer border-0 ${
            isHidden
              ? 'bg-amber-600 text-white'
              : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
          }`}
        >
          <span className="material-symbols-outlined text-[15px]">
            {isHidden ? 'visibility_off' : 'visibility'}
          </span>
        </button>
      </InlineTooltip>

      <InlineTooltip label="Mention to Arc" side="bottom">
        <button
          type="button"
          onClick={() => mentionMcadPartToArc({ part, modelUrl, assemblyDimensions })}
          className="h-7 px-2 rounded-lg bg-elevated hover:bg-[#2563EB] text-[#E2E8F0] hover:text-white flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[14px]">alternate_email</span>
          <span>Arc</span>
        </button>
      </InlineTooltip>

      <InlineTooltip label="Clear Selection (Esc)" side="bottom">
        <button
          type="button"
          onClick={onClear}
          className="w-7 h-7 rounded-lg bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated flex items-center justify-center transition-colors cursor-pointer border-0"
        >
          <span className="material-symbols-outlined text-[15px]">close</span>
        </button>
      </InlineTooltip>
    </div>
  );
};

export interface McadHiddenPartsBarProps {
  hiddenParts: McadPartMeta[];
  onShowPart: (partId: string) => void;
  onShowAll: () => void;
}

/**
 * Always-visible floating top-left capsule whenever 1+ parts are hidden,
 * giving immediate 1-click "Show All" and per-part unhide without opening the Inspector panel.
 */
export const McadHiddenPartsBar: React.FC<McadHiddenPartsBarProps> = ({
  hiddenParts,
  onShowPart,
  onShowAll,
}) => {
  const [listOpen, setListOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (hiddenParts.length === 0) {
      setListOpen(false);
      return;
    }
    if (!listOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setListOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [hiddenParts.length, listOpen]);

  if (hiddenParts.length === 0) return null;

  return (
    <div ref={rootRef} className="relative select-none">
      <div
        className="bg-card rounded-xl p-1 flex items-center gap-1 text-xs border-0"
        style={{ boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)' }}
      >
        <InlineTooltip label="Manage Hidden Parts" side="bottom">
          <button
            type="button"
            onClick={() => setListOpen((v) => !v)}
            aria-expanded={listOpen}
            className={`h-7 px-2 rounded-lg flex items-center gap-1.5 text-[11px] font-medium transition-colors cursor-pointer border-0 ${
              listOpen
                ? 'bg-elevated text-white'
                : 'bg-transparent text-[#E2E8F0] hover:bg-elevated hover:text-white'
            }`}
          >
            <span className="material-symbols-outlined text-[15px] text-amber-400">visibility_off</span>
            <span className="font-mono font-semibold">{hiddenParts.length}</span>
            <span className="text-text-secondary">Hidden</span>
            <span className="material-symbols-outlined text-[14px] text-text-secondary">
              {listOpen ? 'expand_less' : 'expand_more'}
            </span>
          </button>
        </InlineTooltip>

        <InlineTooltip label="Restore All Hidden Parts (Shift+H)" side="bottom">
          <button
            type="button"
            onClick={() => {
              setListOpen(false);
              onShowAll();
            }}
            className="h-7 px-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer border-0"
          >
            <span className="material-symbols-outlined text-[14px]">visibility</span>
            <span>Show All</span>
          </button>
        </InlineTooltip>
      </div>

      {listOpen && (
        <div
          className="absolute left-0 top-10 z-30 w-64 rounded-xl bg-card border-0 p-1.5 flex flex-col gap-1"
          style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.65)' }}
        >
          <div className="px-2 py-1 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-white">Hidden Parts</span>
            <span className="text-[10px] font-mono text-text-secondary">{hiddenParts.length}</span>
          </div>
          <div className="max-h-52 overflow-y-auto flex flex-col gap-0.5">
            {hiddenParts.map((part) => (
              <div
                key={part.id}
                className="h-7 px-2 rounded-lg bg-panel hover:bg-elevated flex items-center justify-between gap-2 transition-colors"
              >
                <span className="text-[11px] text-[#CBD5E1] truncate" title={part.name}>
                  {part.name}
                </span>
                <button
                  type="button"
                  onClick={() => onShowPart(part.id)}
                  title={`Show ${part.name}`}
                  className="h-5 px-1.5 rounded-md bg-elevated hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white flex items-center gap-1 text-[10px] font-medium cursor-pointer border-0 shrink-0 transition-colors"
                >
                  <span className="material-symbols-outlined text-[13px]">visibility</span>
                  <span>Show</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export interface McadViewportStatusOverlayProps {
  isLoading: boolean;
  loadingMessage: string;
  loadError: string | null;
  onRetryStarter?: () => void;
}

export const McadViewportStatusOverlay: React.FC<McadViewportStatusOverlayProps> = ({
  isLoading,
  loadingMessage,
  loadError,
  onRetryStarter,
}) => {
  if (!isLoading && !loadError) return null;
  if (isLoading) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-panel z-30">
        <div className="flex flex-col items-center gap-2.5 bg-card px-5 py-4 rounded-xl shadow-2xl">
          <span className="material-symbols-outlined text-3xl text-blue-400 animate-spin">progress_activity</span>
          <span className="text-[12px] text-[#E2E8F0] font-medium">{loadingMessage}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-panel z-30 p-4">
      <div className="max-w-sm bg-card rounded-xl p-4 flex flex-col gap-3" style={{ boxShadow: '0 12px 32px rgba(0, 0, 0, 0.6)' }}>
        <div className="flex items-center gap-2 text-rose-400">
          <span className="material-symbols-outlined text-[18px]">error</span>
          <span className="text-[13px] font-semibold text-white">CAD Load Failed</span>
        </div>
        <p className="text-[11px] text-text-secondary font-mono break-words">{loadError}</p>
        {onRetryStarter && (
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={onRetryStarter}
              className="h-7 px-3 rounded-lg bg-[#2563EB] hover:bg-blue-500 text-white text-[11px] font-medium cursor-pointer border-0"
            >
              Load Example File
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
