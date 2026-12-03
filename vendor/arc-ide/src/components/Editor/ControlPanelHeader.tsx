import React, { useState, useRef, useEffect } from 'react';
import { formatPanelDisplayName } from './controlPanelBridge';

interface ControlPanelHeaderProps {
  selectedPanel: string;
  setSelectedPanel: (name: string) => void;
  availablePanels: string[];
  isInspectMode: boolean;
  onToggleInspect: () => void;
  onReloadPanel?: () => void;
  monitorOpen: boolean;
  telemetryIsFresh: boolean;
  connectedPort?: string | null;
  baudRate?: number | string;
  isConnecting: boolean;
  onToggleSerial: () => void;
}

export const ControlPanelHeader: React.FC<ControlPanelHeaderProps> = ({
  selectedPanel,
  setSelectedPanel,
  availablePanels,
  isInspectMode,
  onToggleInspect,
  onReloadPanel,
  monitorOpen,
  telemetryIsFresh,
  connectedPort,
  baudRate,
  isConnecting,
  onToggleSerial
}) => {
  const [showPanelDropdown, setShowPanelDropdown] = useState(false);
  const panelDropdownRef = useRef<HTMLDivElement>(null);

  // Close panel switcher dropdown on clicking outside
  useEffect(() => {
    if (!showPanelDropdown) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (panelDropdownRef.current && !panelDropdownRef.current.contains(e.target as Node)) {
        setShowPanelDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPanelDropdown]);

  return (
    <div className="h-11 bg-panel flex items-center justify-between px-3.5 shrink-0 z-30 select-none border-0">
      <div className="flex items-center gap-3 min-w-0">
        {/* Control Panel Switcher Dropdown */}
        <div className="relative" ref={panelDropdownRef}>
          <button
            type="button"
            onClick={() => setShowPanelDropdown(!showPanelDropdown)}
            className="flex items-center gap-2 px-3 py-1.5 bg-card hover:bg-elevated rounded-lg text-[12px] font-semibold text-text-primary transition-all outline-none border-0 shadow-md cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px] text-text-secondary">dashboard</span>
            <span>{formatPanelDisplayName(selectedPanel)}</span>
            <span className="material-symbols-outlined text-xs text-text-secondary ml-0.5">arrow_drop_down</span>
          </button>

          {showPanelDropdown && (
            <div className="absolute top-full left-0 mt-1.5 w-56 bg-card rounded-xl shadow-2xl z-50 overflow-hidden p-1.5 animate-in fade-in slide-in-from-top-1 duration-150 border-0">
              {availablePanels.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPanel('control_panel.html');
                    setShowPanelDropdown(false);
                  }}
                  className="w-full text-left px-3 py-2 text-xs flex items-center justify-between rounded-lg text-text-primary font-semibold bg-bg-active border-0 cursor-pointer"
                >
                  <span>{formatPanelDisplayName('control_panel.html')}</span>
                  <span className="material-symbols-outlined text-[14px] text-accent-cyan">check</span>
                </button>
              ) : (
                availablePanels.map(p => {
                  const isSelected = selectedPanel === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setSelectedPanel(p);
                        setShowPanelDropdown(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between rounded-lg transition-colors border-0 cursor-pointer ${
                        isSelected ? 'bg-bg-active text-text-primary font-semibold' : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                      }`}
                    >
                      <span className="truncate flex-1">{formatPanelDisplayName(p)}</span>
                      {isSelected && (
                        <span className="material-symbols-outlined text-[14px] text-accent-cyan shrink-0 ml-2">check</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        {/* Refresh / Reload View Button */}
        {onReloadPanel && (
          <button
            type="button"
            onClick={onReloadPanel}
            className="flex items-center justify-center p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-all outline-none border-0 cursor-pointer"
            title="Reload 3D View & Canvas"
          >
            <span className="material-symbols-outlined text-[18px]">
              refresh
            </span>
          </button>
        )}

        {/* Visual Inspector Toggle */}
        <button
          type="button"
          onClick={onToggleInspect}
          className={`flex items-center justify-center p-1.5 rounded-lg transition-all outline-none border-0 cursor-pointer ${
            isInspectMode ? 'text-primary bg-primary/15' : 'text-text-secondary hover:text-text-primary hover:bg-bg-hover'
          }`}
          title="Inspect UI Elements"
        >
          <span className="material-symbols-outlined text-[18px]">
            {isInspectMode ? 'near_me' : 'developer_mode'}
          </span>
        </button>

        {/* Port Status */}
        {monitorOpen && (
          <div className="flex items-center gap-2 text-text-secondary text-[11px] font-semibold bg-card px-2.5 py-1 rounded-lg">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                telemetryIsFresh ? 'bg-emerald-400 shadow-[0_0_8px_#10b981]' : 'bg-zinc-600 animate-pulse'
              }`}
            />
            <span>
              {connectedPort || 'COM'} @ {baudRate || 115200}
            </span>
          </div>
        )}

        {/* Connect / Disconnect Button */}
        <button
          type="button"
          onClick={onToggleSerial}
          disabled={isConnecting}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-[11px] font-semibold transition-all duration-200 outline-none border-0 cursor-pointer shadow-md ${
            monitorOpen
              ? 'bg-status-error-bg text-accent-rose hover:bg-bg-hover'
              : 'bg-elevated text-text-primary hover:bg-elevated-hover disabled:opacity-40'
          }`}
        >
          <span className="material-symbols-outlined text-[15px]">
            {isConnecting ? 'sync' : monitorOpen ? 'power_off' : 'power'}
          </span>
          <span>{isConnecting ? 'Connecting...' : monitorOpen ? 'Disconnect' : 'Connect'}</span>
        </button>
      </div>
    </div>
  );
};
