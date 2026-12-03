import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { InlineTooltip } from '../Common/InlineTooltip';
import { ZeroBouncePopover } from '../Common/SotaMotion';
import { useDownloadManagerStore } from '../../stores/downloadManagerStore';
import type { McadExportFormat } from './mcadExportEngine';
import type { ActiveEcadPcbSummary } from './mcadEcadBridge';
import type { McadRecentItem } from '../../stores/mcadStore';
import { McadRecentProjectsMenu } from './McadRecentProjectsMenu';

export type { McadExportFormat };

export interface McadHeaderProps {
  modelUrl: string | null;
  assemblyDimensions?: { x: number; y: number; z: number } | null;
  partCount: number;
  partsOpen: boolean;
  recentItems: McadRecentItem[];
  exportingFormat: McadExportFormat | null;
  ecadSummary?: ActiveEcadPcbSummary | null;
  activeProjectName?: string | null;
  activeProjectPath?: string | null;
  hasOpenWorkspace?: boolean;
  runtimeReady?: boolean;
  runtimeInstalling?: boolean;
  runtimeStatusLabel?: string;
  onCreateProject: () => void;
  onLoadProject: () => void;
  onCloseProject?: () => void;
  onOpenProjectPanel?: () => void;
  cadTagDismissed?: boolean;
  onDismissCadTag?: () => void;
  onInstallRuntime?: () => void;
  onToggleParts: () => void;
  onReload?: () => void;
  onSelectRecent: (item: McadRecentItem) => void;
  onRevealRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRequestDeleteRecent: (item: McadRecentItem) => void;
  onClearRecent: () => void;
  onSyncRecent?: () => void;
  onExport: (format: McadExportFormat) => void;
}

/**
 * Product 3D top header bar — mirrors Circuit tab (EcadToolbar) top-left project lifecycle:
 * Folder menu (Create, Load, Close, Recent with Reveal/Remove/Delete + Clear All),
 * Engine Install badge, Reload, Inspector toggle, and Export split button.
 */
export const McadHeader: React.FC<McadHeaderProps> = ({
  modelUrl,
  partsOpen,
  recentItems,
  exportingFormat,
  activeProjectName,
  activeProjectPath,
  hasOpenWorkspace = false,
  runtimeReady,
  runtimeInstalling,
  runtimeStatusLabel,
  onCreateProject,
  onLoadProject,
  onCloseProject,
  onOpenProjectPanel,
  cadTagDismissed = false,
  onDismissCadTag,
  onInstallRuntime,
  onToggleParts,
  onReload,
  onSelectRecent,
  onRevealRecent,
  onRemoveRecent,
  onRequestDeleteRecent,
  onClearRecent,
  onSyncRecent,
  onExport,
}) => {
  const [openMenu, setOpenMenu] = useState<'file' | 'export' | null>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && target.closest?.('[data-mcad-recent-portal="true"]')) return;
      if (headerRef.current && !headerRef.current.contains(target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const fileLabel = activeProjectName || (modelUrl ? modelUrl.split(/[\\/]/).pop() : 'Product 3D');

  return (
    <div
      ref={headerRef}
      className="h-12 px-3 bg-card flex items-center justify-between gap-3 shrink-0 select-none z-30"
      style={{ boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)' }}
    >
      {/* Left: Folder Icon + Project Dropdown (Circuit-Tab Parity) */}
      <div className="flex items-center gap-1.5 shrink-0 pr-3.5 min-w-0">
        <div className="relative flex items-center">
          <InlineTooltip label="3D Product Projects" side="bottom" align="left">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
              className="p-1 rounded-md text-text-secondary hover:text-primary-bright flex items-center justify-center cursor-pointer shrink-0 transition-colors border-0 bg-transparent"
            >
              <span className="material-symbols-outlined text-[18px]">folder_open</span>
            </button>
          </InlineTooltip>

          <AnimatePresence>
            {openMenu === 'file' && (
              <ZeroBouncePopover
                direction="down"
                className="absolute left-0 top-8 z-50 w-64 rounded-xl bg-card p-1.5 flex flex-col gap-0.5 border-0"
                style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onCreateProject();
                  }}
                  className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0 bg-transparent"
                >
                  <span className="material-symbols-outlined text-[15px] text-primary">create_new_folder</span>
                  <span>Create</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onLoadProject();
                  }}
                  className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0 bg-transparent"
                >
                  <span className="material-symbols-outlined text-[15px] text-[#3B82F6]">folder_open</span>
                  <span>Load</span>
                </button>

                {hasOpenWorkspace && onCloseProject && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onCloseProject();
                    }}
                    className="h-8 px-2.5 rounded-lg text-left text-[12px] font-medium text-text-secondary hover:text-text-primary hover:bg-elevated flex items-center gap-2 cursor-pointer transition-colors border-0 bg-transparent"
                  >
                    <span className="material-symbols-outlined text-[15px]">close</span>
                    <span>Close Project</span>
                  </button>
                )}

                <McadRecentProjectsMenu
                  recentItems={recentItems}
                  activeProjectPath={activeProjectPath}
                  modelUrl={modelUrl}
                  menuOpen={openMenu === 'file'}
                  containerRef={headerRef}
                  onCloseParentMenu={() => setOpenMenu(null)}
                  onSelectRecent={onSelectRecent}
                  onRevealRecent={onRevealRecent}
                  onRemoveRecent={onRemoveRecent}
                  onRequestDeleteRecent={onRequestDeleteRecent}
                  onClearRecent={onClearRecent}
                  onSyncRecent={onSyncRecent}
                />
              </ZeroBouncePopover>
            )}
          </AnimatePresence>
        </div>

        {/* Active Project / Model Title */}
        <button
          type="button"
          onClick={() => {
            if (activeProjectName && onOpenProjectPanel) onOpenProjectPanel();
            else setOpenMenu(openMenu === 'file' ? null : 'file');
          }}
          className="text-[13px] font-semibold text-white truncate max-w-[220px] hover:text-primary-bright transition-colors cursor-pointer border-0 bg-transparent p-0"
          title={activeProjectName || modelUrl || 'Product 3D'}
        >
          {fileLabel}
        </button>
      </div>

      {/* Right: Engine Status, Reload, Inspector & Export */}
      <div className="flex items-center gap-2 shrink-0 select-none">
        {(runtimeInstalling || (!cadTagDismissed && runtimeReady !== undefined)) && (
          <div
            className={`h-7 pl-2.5 ${onDismissCadTag && !runtimeInstalling ? 'pr-1' : 'pr-2.5'} rounded-xl border-0 shadow-[0_2px_10px_rgba(0,0,0,0.35)] flex items-center gap-1.5 text-[11px] font-medium shrink-0 transition-colors ${
              runtimeReady && !runtimeInstalling
                ? 'bg-[#161B24]'
                : 'bg-amber-950/70'
            }`}
          >
            {runtimeReady && !runtimeInstalling ? (
              <InlineTooltip label={runtimeStatusLabel || '3D CAD Engine installed and ready'} side="bottom">
                <span className="flex items-center gap-1.5 text-[#10B981]">
                  <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                  <span>CAD Ready</span>
                </span>
              </InlineTooltip>
            ) : (
              <InlineTooltip label={runtimeStatusLabel || 'Install local OpenCASCADE CAD engine (~140 MB)'} side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    if (runtimeInstalling) {
                      useDownloadManagerStore.getState().restoreModal();
                    } else {
                      onInstallRuntime?.();
                    }
                  }}
                  className="flex items-center gap-1.5 text-amber-200 hover:text-amber-100 cursor-pointer bg-transparent border-0 p-0 transition-colors"
                >
                  <span className={`material-symbols-outlined text-[14px] ${runtimeInstalling ? 'animate-spin' : ''}`}>
                    {runtimeInstalling ? 'progress_activity' : 'download'}
                  </span>
                  <span>{runtimeInstalling ? runtimeStatusLabel || 'Installing CAD...' : 'Install CAD (~140MB)'}</span>
                </button>
              </InlineTooltip>
            )}
            {onDismissCadTag && !runtimeInstalling && (
              <button
                type="button"
                aria-label="Close CAD status"
                onClick={onDismissCadTag}
                className="w-5 h-5 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#222834] cursor-pointer bg-transparent border-0 transition-colors"
              >
                <span className="material-symbols-outlined text-[13px]">close</span>
              </button>
            )}
          </div>
        )}

        <div className="flex items-center bg-panel rounded-xl p-1 gap-0.5 shrink-0 select-none">
          {onReload && (
            <InlineTooltip label="Reload 3D Model" side="bottom">
              <button
                type="button"
                onClick={onReload}
                aria-label="Reload 3D Model"
                className="h-7 w-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors border-0 bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated"
              >
                <span className="material-symbols-outlined text-[15px]">refresh</span>
              </button>
            </InlineTooltip>
          )}

          <div className="w-[1px] h-3.5 bg-white/[0.08] mx-0.5 shrink-0" />

          <InlineTooltip label={partsOpen ? 'Close Inspector' : 'Open Inspector'} side="bottom">
            <button
              type="button"
              onClick={onToggleParts}
              aria-label="Toggle Inspector"
              className={`h-7 w-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors border-0 ${
                partsOpen
                  ? 'bg-primary text-on-primary'
                  : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
              }`}
            >
              <span className="material-symbols-outlined text-[15px]">dock_to_left</span>
            </button>
          </InlineTooltip>

          <div className="relative flex items-center">
            <InlineTooltip
              label={exportingFormat ? `Exporting .${exportingFormat.toUpperCase()}...` : 'Export 3D Model'}
              side="bottom"
              align="right"
            >
              <div
                className={`flex items-center rounded-lg transition-colors ${
                  openMenu === 'export'
                    ? 'bg-elevated text-text-primary'
                    : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-elevated'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onExport('step')}
                  disabled={Boolean(exportingFormat) || !hasOpenWorkspace}
                  aria-label="Export 3D Model"
                  className="h-7 px-1.5 rounded-l-lg disabled:opacity-35 flex items-center justify-center cursor-pointer border-0 bg-transparent text-inherit"
                >
                  <span className={`material-symbols-outlined text-[15px] ${exportingFormat ? 'animate-spin' : ''}`}>
                    {exportingFormat ? 'progress_activity' : 'ios_share'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'export' ? null : 'export')}
                  disabled={Boolean(exportingFormat) || !hasOpenWorkspace}
                  aria-label="Export Formats"
                  className="h-7 pr-1 pl-0.5 rounded-r-lg disabled:opacity-35 flex items-center justify-center cursor-pointer border-0 bg-transparent text-inherit opacity-75 hover:opacity-100"
                >
                  <span className="material-symbols-outlined text-[13px]">expand_more</span>
                </button>
              </div>
            </InlineTooltip>

            <AnimatePresence>
              {openMenu === 'export' && (
                <ZeroBouncePopover
                  direction="down"
                  className="absolute right-0 top-9 z-50 w-52 rounded-xl bg-card p-1.5 flex flex-col gap-0.5 border-0 select-none"
                  style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
                >
                  {(['step', 'stl', 'glb', 'obj'] as McadExportFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onExport(fmt);
                      }}
                      className="h-8 px-2.5 rounded-lg flex items-center justify-between text-left text-[12px] text-text-secondary hover:text-text-primary hover:bg-elevated transition-colors cursor-pointer border-0 bg-transparent"
                    >
                      <div className="flex items-center gap-2">
                        <span className="material-symbols-outlined text-[15px] text-text-secondary">
                          {fmt === 'step'
                            ? 'deployed_code'
                            : fmt === 'stl'
                            ? 'view_in_ar'
                            : fmt === 'glb'
                            ? '3d_rotation'
                            : 'category'}
                        </span>
                        <span className="font-medium text-text-primary">.{fmt.toUpperCase()}</span>
                      </div>
                      <span className="text-[10px] font-mono text-text-secondary">
                        {fmt === 'step' ? 'BREP (CAD)' : fmt === 'stl' ? 'Mesh' : fmt === 'glb' ? 'WebGL' : 'Wavefront'}
                      </span>
                    </button>
                  ))}
                </ZeroBouncePopover>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
};
