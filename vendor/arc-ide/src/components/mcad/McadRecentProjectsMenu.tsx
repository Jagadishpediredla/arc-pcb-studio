import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { arcToast } from '../../utils/toast';
import type { McadRecentItem } from '../../stores/mcadStore';

interface McadRecentProjectsMenuProps {
  recentItems: McadRecentItem[];
  activeProjectPath?: string | null;
  modelUrl?: string | null;
  menuOpen: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onCloseParentMenu: () => void;
  onSelectRecent: (item: McadRecentItem) => void;
  onRevealRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRequestDeleteRecent: (item: McadRecentItem) => void;
  onClearRecent: () => void;
  onSyncRecent?: () => void;
}

const normalizeRecentPath = (p?: string | null) =>
  (p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export const McadRecentProjectsMenu: React.FC<McadRecentProjectsMenuProps> = ({
  recentItems,
  activeProjectPath,
  modelUrl,
  menuOpen,
  containerRef,
  onCloseParentMenu,
  onSelectRecent,
  onRevealRecent,
  onRemoveRecent,
  onRequestDeleteRecent,
  onClearRecent,
  onSyncRecent,
}) => {
  const recentActionMenuRef = useRef<HTMLDivElement>(null);
  const [recentActionMenu, setRecentActionMenu] = useState<{
    item: McadRecentItem;
    top: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    if (!menuOpen) {
      setRecentActionMenu(null);
      return;
    }
    onSyncRecent?.();
    const timer = window.setInterval(() => onSyncRecent?.(), 2000);
    return () => window.clearInterval(timer);
  }, [menuOpen, onSyncRecent]);

  useEffect(() => {
    if (!recentActionMenu) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inMenu = Boolean(recentActionMenuRef.current && recentActionMenuRef.current.contains(target));
      const inContainer = Boolean(containerRef.current && containerRef.current.contains(target));
      if (!inMenu && !inContainer) {
        setRecentActionMenu(null);
        onCloseParentMenu();
      } else if (!inMenu) {
        setRecentActionMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [recentActionMenu, containerRef, onCloseParentMenu]);

  if (recentItems.length === 0) return null;

  const normActiveRoot = normalizeRecentPath(activeProjectPath);
  const normModel = normalizeRecentPath(modelUrl);

  return (
    <>
      <div className="h-[1px] bg-white/[0.06] my-1 mx-1" />
      <div className="px-2.5 py-1 flex items-center justify-between">
        <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
          Recent
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setRecentActionMenu(null);
            onClearRecent();
          }}
          className="text-[10px] text-text-secondary hover:text-accent-rose cursor-pointer transition-colors border-0 bg-transparent"
        >
          Clear All
        </button>
      </div>
      <div className="flex flex-col gap-0.5 max-h-52 overflow-y-auto custom-scrollbar">
        <TooltipProvider delayDuration={120}>
          {recentItems.slice(0, 8).map((item) => {
            const normItem = normalizeRecentPath(item.path);
            const isActiveItem = Boolean(
              normItem &&
                ((normActiveRoot && (normItem === normActiveRoot || normItem.startsWith(`${normActiveRoot}/`))) ||
                  (normModel && (normItem === normModel || normModel.startsWith(`${normItem}/`))))
            );
            const isMenuForItem = recentActionMenu?.item.path === item.path;
            return (
              <Tooltip key={item.path}>
                <TooltipTrigger asChild>
                  <div
                    onClick={() => {
                      setRecentActionMenu(null);
                      onCloseParentMenu();
                      onSelectRecent(item);
                    }}
                    className={`group/recent relative flex items-center justify-between h-7 px-2 rounded-lg text-left transition-colors cursor-pointer select-none ${
                      isActiveItem ? 'bg-elevated text-text-primary' : 'hover:bg-elevated/70'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1 h-full">
                      <span
                        className={`material-symbols-outlined text-[14px] shrink-0 ${
                          isActiveItem
                            ? 'text-primary-bright'
                            : 'text-text-secondary group-hover/recent:text-primary-bright'
                        }`}
                      >
                        {item.kind === 'project' ? 'deployed_code' : 'view_in_ar'}
                      </span>
                      <span
                        className={`text-[11px] truncate flex-1 ${
                          isActiveItem
                            ? 'text-text-primary font-semibold'
                            : 'text-text-secondary group-hover/recent:text-text-primary'
                        }`}
                      >
                        {item.name}
                      </span>
                      {isActiveItem && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      )}
                    </div>

                    <button
                      type="button"
                      aria-label="Project options"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isMenuForItem) {
                          setRecentActionMenu(null);
                          return;
                        }
                        const rect = e.currentTarget.getBoundingClientRect();
                        setRecentActionMenu({
                          item,
                          top: Math.min(rect.top, window.innerHeight - 160),
                          left: Math.min(rect.right + 10, window.innerWidth - 190),
                        });
                      }}
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ml-1.5 transition-all cursor-pointer border-0 bg-transparent ${
                        isMenuForItem
                          ? 'opacity-100 bg-white/10 text-text-primary'
                          : 'opacity-0 group-hover/recent:opacity-100 text-text-secondary hover:text-text-primary hover:bg-white/10'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[14px]">more_vert</span>
                    </button>
                  </div>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  align="center"
                  sideOffset={14}
                  className="max-w-md p-2 bg-[#0E1015] shadow-[0_14px_36px_rgba(0,0,0,0.7)] border-0 rounded-lg flex flex-col gap-0.5 z-[100060] pointer-events-none select-none"
                >
                  <div className="text-[9px] uppercase font-bold tracking-wider text-text-secondary">
                    Location
                  </div>
                  <div className="font-mono text-[11px] text-text-primary break-all select-all leading-snug">
                    {item.path}
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </TooltipProvider>
      </div>

      {recentActionMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={recentActionMenuRef}
            data-mcad-recent-portal="true"
            style={{ top: recentActionMenu.top, left: recentActionMenu.left }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-[100065] w-44 rounded-xl bg-[#161B24] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.85)] border-0 flex flex-col gap-0.5 select-none"
          >
            <button
              type="button"
              onClick={() => {
                const target = recentActionMenu.item.path;
                setRecentActionMenu(null);
                onRevealRecent(target);
              }}
              className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
            >
              <span className="material-symbols-outlined text-[14px]">folder_open</span>
              <span>Open in Explorer</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const target = recentActionMenu.item.path;
                setRecentActionMenu(null);
                try {
                  await navigator.clipboard.writeText(target);
                  arcToast.success('Path copied');
                } catch {
                  arcToast.error('Could not copy path');
                }
              }}
              className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
            >
              <span className="material-symbols-outlined text-[14px]">content_copy</span>
              <span>Copy Path</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const target = recentActionMenu.item.path;
                setRecentActionMenu(null);
                onRemoveRecent(target);
              }}
              className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
            >
              <span className="material-symbols-outlined text-[14px]">close</span>
              <span>Remove from Recent</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetItem = recentActionMenu.item;
                setRecentActionMenu(null);
                onCloseParentMenu();
                onRequestDeleteRecent(targetItem);
              }}
              className="w-full h-7 px-2.5 rounded-lg flex items-center gap-2 text-[11.5px] font-medium text-red-400 hover:text-red-300 hover:bg-[#222834] transition-colors cursor-pointer border-0 bg-transparent text-left"
            >
              <span className="material-symbols-outlined text-[14px]">delete_forever</span>
              <span>Delete from Disk</span>
            </button>
          </div>,
          document.body
        )}
    </>
  );
};
