import React, { useCallback, useEffect, useState } from 'react';
import { EcadWorkspace } from '@arc-ide/components/ecad/EcadWorkspace';
import {
  setPaneFullscreenState,
  resetAllFullscreenPaneStates,
} from '@arc-ide/services/fullscreenPaneTracker';
import { StudioExportMenu } from './StudioExportMenu';

interface StudioCircuitPaneProps {
  paneId?: string;
}

/**
 * StudioCircuitPane — Borderless single-surface Circuit workspace for ARC Circuit.
 *
 * Eliminates the redundant multi-tab `CIRCUIT` header bar and 4-block split-pane
 * controls, placing clean standalone Export and Fullscreen actions directly in the
 * top-right of the Circuit toolbar while supporting Bottom Floating Chat in fullscreen.
 */
export const StudioCircuitPane: React.FC<StudioCircuitPaneProps> = React.memo(
  ({ paneId = 'arc-circuit-main-pane' }) => {
    const [isFullscreen, setIsFullscreen] = useState(false);

    useEffect(() => {
      setPaneFullscreenState(paneId, isFullscreen, 'circuit');
      return () => {
        setPaneFullscreenState(paneId, false, 'circuit');
      };
    }, [paneId, isFullscreen]);

    useEffect(() => {
      return () => {
        resetAllFullscreenPaneStates();
      };
    }, []);

    useEffect(() => {
      if (!isFullscreen) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          const activeEl = document.activeElement as HTMLElement | null;
          const isEditing =
            activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              activeEl.isContentEditable);
          if (!isEditing) {
            setIsFullscreen(false);
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [isFullscreen]);

    const handleToggleFullscreen = useCallback(() => {
      setIsFullscreen((prev) => !prev);
    }, []);

    return (
      <div
        data-pane-id={paneId}
        data-pane-fullscreen={isFullscreen ? 'true' : 'false'}
        className={
          isFullscreen
            ? 'arc-circuit-pane fixed inset-0 z-50 flex flex-col bg-[#161B24] overflow-hidden'
            : 'arc-circuit-pane relative flex-1 min-w-0 h-full flex flex-col rounded-[14px] bg-[#161B24] overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.45)]'
        }
      >
        {/* Top-right Export dropdown + Fullscreen toggle aligned inside the ECAD toolbar */}
        <div className="absolute top-[10px] right-2.5 z-40 flex items-center gap-1.5">
          <StudioExportMenu />
          <button
            type="button"
            onClick={handleToggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            data-studio-fullscreen-btn="true"
            className="h-7 w-7 rounded-[8px] flex items-center justify-center bg-transparent hover:bg-white/[0.08] text-[#94A3B8] hover:text-white transition-colors cursor-pointer border-0 outline-none"
          >
            <span className="material-symbols-outlined text-[16px] leading-none">
              {isFullscreen ? 'close_fullscreen' : 'open_in_full'}
            </span>
          </button>
        </div>

        <div data-tile-id="circuit" className="flex-1 min-h-0 w-full flex flex-col relative overflow-hidden">
          <EcadWorkspace isActive={true} />
        </div>
      </div>
    );
  }
);

StudioCircuitPane.displayName = 'StudioCircuitPane';
