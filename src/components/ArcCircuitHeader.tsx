import React, { useCallback } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { Home } from 'lucide-react';
import { isTauriRuntime } from '@arc-ide/services/ipc/tauriClient';

interface ArcCircuitHeaderProps {
  showHomeButton?: boolean;
  onGoHome?: () => void;
}

export const ArcCircuitHeader: React.FC<ArcCircuitHeaderProps> = React.memo(
  ({ showHomeButton = false, onGoHome }) => {
    const handleMinimize = useCallback(() => {
      if (!isTauriRuntime()) return;
      void getCurrentWindow().minimize().catch(() => {});
    }, []);

    const handleMaximize = useCallback(() => {
      if (!isTauriRuntime()) return;
      void getCurrentWindow().toggleMaximize().catch(() => {});
    }, []);

    const handleClose = useCallback(async () => {
      if (!isTauriRuntime()) {
        window.close();
        return;
      }
      const appWindow = getCurrentWindow();
      try {
        await appWindow.close();
        return;
      } catch {
        // Fallback to Rust exit_app
      }
      try {
        await invoke('exit_app');
        return;
      } catch {
        // Fallback to window destroy / process exit
      }
      try {
        await appWindow.destroy();
      } catch {
        try {
          const { exit } = await import('@tauri-apps/plugin-process');
          await exit(0);
        } catch {
          window.close();
        }
      }
    }, []);

    return (
      <header
        data-tauri-drag-region
        className="h-11 shrink-0 w-full bg-transparent select-none flex items-center justify-between px-4 relative z-40"
      >
        {/* Left: ARC CIRCUIT Brand Wordmark + Floating Home Button */}
        <div className="flex items-center gap-3 shrink-0">
          <div
            data-tauri-drag-region
            className="flex items-center gap-2 shrink-0 pointer-events-none"
          >
            <span className="font-spacex text-[13px] tracking-[1.8px] text-[#F8FAFC]/95 leading-none whitespace-nowrap">
              aRC CIRCUIT
            </span>
          </div>

          {showHomeButton && onGoHome && (
            <button
              type="button"
              data-testid="arc-header-home-btn"
              onClick={onGoHome}
              className="arc-glass-btn h-7 px-3 rounded-[9px] text-[#CBD5E1] hover:text-white text-[11.5px] font-medium flex items-center gap-1.5 border-0 cursor-pointer whitespace-nowrap shrink-0"
              title="Back to Home"
            >
              <Home className="w-3.5 h-3.5 text-[#7DD3FC]" />
              <span>Home</span>
            </button>
          )}
        </div>

        {/* Center: Draggable Titlebar Spacer (double-click maximizes) */}
        <div
          data-tauri-drag-region
          onDoubleClick={handleMaximize}
          className="flex-1 h-full min-w-[40px]"
        />

        {/* Right: Window Controls */}
        <div className="flex items-center gap-1 -mr-1 shrink-0">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label="Minimize Window"
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-white/[0.07] transition-colors text-[#94A3B8] hover:text-white border-0 bg-transparent cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
              <line x1="1" y1="5" x2="9" y2="5" strokeWidth="1.25" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            onClick={handleMaximize}
            aria-label="Maximize Window"
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-white/[0.07] transition-colors text-[#94A3B8] hover:text-white border-0 bg-transparent cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
              <rect x="1" y="1" width="8" height="8" rx="1.5" strokeWidth="1.25" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => void handleClose()}
            aria-label="Close Window"
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-rose-500/20 transition-colors text-[#94A3B8] hover:text-rose-400 border-0 bg-transparent cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
              <path d="M 1.75 1.75 L 8.25 8.25 M 8.25 1.75 L 1.75 8.25" strokeWidth="1.25" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>
    );
  }
);

ArcCircuitHeader.displayName = 'ArcCircuitHeader';
