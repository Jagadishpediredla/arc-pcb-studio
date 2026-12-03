import React, { useState, useRef, useMemo } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { InlineTooltip } from '../Common/InlineTooltip';
import { deviceAliasStore } from '../../services/deviceAliasStore';
import { arcBleClient } from '../../services/ble/arc-ble-client';
import {
  BAUD_OPTIONS,
  POPULAR_BAUD_RATES,
  DetectedPortItem
} from './serialMonitorTypes';

interface SerialControlBarProps {
  connectedPort: string | null;
  isMonitoring: boolean;
  baudRate: number | string;
  detectedPorts: DetectedPortItem[];
  bleStatusTrigger: number;
  onConnect?: (port: string) => void;
  onBaudChange?: (baud: number | string) => void;
  onToggleMonitor: () => void;
  isSerialPaused: boolean;
  onTogglePause: () => void;
  pausedCount: number;
  autoScrollLocked: boolean;
  onToggleAutoScroll: () => void;
  isRecording: boolean;
  onToggleRecording: () => void;
  recordedCount: number;
  onSendToAi: () => void;
  showTimestamps: boolean;
  onToggleTimestamps: () => void;
  hideUsbpTelemetry?: boolean;
  onToggleHideUsbp?: () => void;
  onCopyAllLogs: () => void;
  onExportLogsSingle: () => void;
  isResetting: boolean;
  onHardwareReset: () => void;
}

export const SerialControlBar: React.FC<SerialControlBarProps> = ({
  connectedPort,
  isMonitoring,
  baudRate,
  detectedPorts,
  bleStatusTrigger,
  onConnect,
  onBaudChange,
  onToggleMonitor,
  isSerialPaused,
  onTogglePause,
  pausedCount,
  autoScrollLocked,
  onToggleAutoScroll,
  isRecording,
  onToggleRecording,
  recordedCount,
  onSendToAi,
  showTimestamps,
  onToggleTimestamps,
  hideUsbpTelemetry = false,
  onToggleHideUsbp,
  onCopyAllLogs,
  onExportLogsSingle,
  isResetting,
  onHardwareReset
}) => {
  const [showPortMenu, setShowPortMenu] = useState(false);
  const [showBaudMenu, setShowBaudMenu] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);

  const portMenuRef = useRef<HTMLDivElement>(null);
  const baudMenuRef = useRef<HTMLDivElement>(null);
  const toolsMenuRef = useRef<HTMLDivElement>(null);


  const supportsHardwareReset = useMemo(() => {
    if (!connectedPort || connectedPort.startsWith('ble://')) return false;
    return true;
  }, [connectedPort]);

  const { physicalPorts, virtualPorts, allPorts } = useMemo(() => {
    const physical: DetectedPortItem[] = [];
    const virtual: DetectedPortItem[] = [];

    // Live BLE Device
    const liveBle = arcBleClient.getConnectedDevice();
    if (liveBle && arcBleClient.getIsConnected()) {
      physical.push({
        path: `ble://${liveBle.name}`,
        manufacturer: 'Wireless BLE Device',
        isUsb: false
      });
    }

    if (connectedPort && connectedPort.startsWith('ble://') && !physical.some(p => p.path === connectedPort)) {
      physical.push({
        path: connectedPort,
        manufacturer: 'Wireless BLE Device',
        isUsb: false
      });
    }

    detectedPorts.forEach(p => {
      if (physical.some(existing => existing.path.toLowerCase() === p.path.toLowerCase())) {
        return;
      }
      const m = (p.manufacturer || '').toLowerCase();
      const isUsb = Boolean(p.isUsb);
      const hasVid = Boolean(p.vendorId && p.vendorId !== '0' && p.vendorId !== '0000');
      const hasPid = Boolean(p.productId && p.productId !== '0' && p.productId !== '0000');
      const isNotVirtual = m && !m.includes('bluetooth') && !m.includes('standard serial') && m !== 'microsoft' && m !== 'unknown';

      if (p.path.startsWith('ble://') || isUsb || hasVid || hasPid || isNotVirtual) {
        physical.push(p);
      } else {
        virtual.push(p);
      }
    });

    if (connectedPort && !physical.some(p => p.path.toLowerCase() === connectedPort.toLowerCase()) && !virtual.some(p => p.path.toLowerCase() === connectedPort.toLowerCase())) {
      physical.unshift({
        path: connectedPort,
        manufacturer: connectedPort.startsWith('ble://') ? 'Wireless BLE Device' : 'Serial Port',
        isUsb: !connectedPort.startsWith('ble://')
      });
    }

    return { physicalPorts: physical, virtualPorts: virtual, allPorts: [...physical, ...virtual] };
  }, [detectedPorts, connectedPort, bleStatusTrigger]);

  const primaryPorts = physicalPorts.length > 0 ? physicalPorts : (allPorts.length > 0 ? allPorts : detectedPorts);
  const defaultAutoPort = physicalPorts[0]?.path || detectedPorts[0]?.path || null;
  const displayPort = connectedPort || defaultAutoPort || "No Port";
  const isBlePort = Boolean(displayPort && (displayPort.startsWith('ble://') || displayPort.toUpperCase().startsWith('BLE - ')));
  const isAutoBaud = baudRate === 'Auto' || baudRate === 'auto' || !baudRate;

  const handleConnectClick = () => {
    if (!connectedPort && defaultAutoPort && onConnect) {
      onConnect(defaultAutoPort);
    }
    onToggleMonitor();
  };

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-panel border-b border-white/[0.06] shrink-0 select-none relative z-30 min-h-[38px] w-full">
      {/* Left Cluster: Port, Baud, Connection, Pause */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Port Selector Dropdown */}
        <PopoverPrimitive.Root open={showPortMenu} onOpenChange={setShowPortMenu}>
          <PopoverPrimitive.Anchor asChild>
            <div className="relative shrink-0" ref={portMenuRef}>
              <InlineTooltip label={isMonitoring ? `Active: ${connectedPort || displayPort}` : (connectedPort ? `Selected: ${connectedPort}` : "Select Port")} side="bottom">
                <button
                  onClick={() => !isMonitoring && setShowPortMenu(!showPortMenu)}
                  disabled={isMonitoring}
                  className={`flex items-center gap-1.5 px-2.5 h-7 rounded bg-white/[0.05] hover:bg-white/[0.09] active:bg-white/[0.13] transition-all text-xs text-text-primary ${isMonitoring ? 'opacity-50 cursor-not-allowed' : ''} font-sans font-medium border-0 cursor-pointer`}
                >
                  <span className={`material-symbols-outlined text-[14px] ${displayPort.startsWith('ble://') ? 'text-cyan-400' : 'text-primary'}`}>
                    {displayPort.startsWith('ble://') ? 'bluetooth' : (connectedPort || defaultAutoPort ? 'cable' : 'auto_awesome')}
                  </span>
                  <span className="truncate max-w-[130px] font-sans font-semibold text-xs">
                    {displayPort.startsWith('ble://') ? `BLE - ${displayPort.replace(/^ble:\/\//, '')}` : displayPort}
                  </span>
                  <span className={`material-symbols-outlined text-xs text-zinc-400 transition-transform duration-200 ${showPortMenu ? 'rotate-180' : ''}`}>expand_more</span>
                </button>
              </InlineTooltip>
            </div>
          </PopoverPrimitive.Anchor>

          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content
              side="bottom"
              align="start"
              sideOffset={6}
              collisionPadding={12}
              className="z-[9999] w-72 bg-panel border-0 rounded-2xl shadow-2xl shadow-black/90 py-1 max-h-72 flex flex-col animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 outline-none select-none"
            >
              <div className="px-3 py-1.5 text-[9px] font-bold text-zinc-400 uppercase tracking-wider border-b border-white/[0.06] shrink-0 flex items-center justify-between">
                <span>External Devices & Boards</span>
                <span className="text-[10px] text-primary font-sans">{primaryPorts.length} detected</span>
              </div>
              <div className="overflow-y-auto custom-scrollbar flex-1 p-1 space-y-0.5">
                <button
                  onClick={() => {
                    setShowPortMenu(false);
                    window.dispatchEvent(new CustomEvent('arc-open-ble-radar'));
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 mb-1 bg-card hover:bg-elevated text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-[15px] text-cyan-400">bluetooth_searching</span>
                    <span className="font-medium text-xs text-white">Scan Wireless Controllers</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-sans font-semibold">BLE</span>
                </button>

                {primaryPorts.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-zinc-500 italic">
                    <span className="material-symbols-outlined text-base block mb-1 opacity-50">usb_off</span>
                    No hardware found
                  </div>
                ) : (
                  primaryPorts.map(port => {
                    const isSelected = connectedPort === port.path;
                    const portNickname = deviceAliasStore.getNickname({
                      port: port.path,
                      serialNumber: port.serialNumber,
                      vendorId: port.vendorId ? (parseInt(String(port.vendorId), 16) || parseInt(String(port.vendorId), 10)) : undefined,
                      productId: port.productId ? (parseInt(String(port.productId), 16) || parseInt(String(port.productId), 10)) : undefined,
                      boardName: port.manufacturer
                    });
                    const displayName = (portNickname && portNickname !== port.path)
                      ? portNickname
                      : (port.manufacturer && port.manufacturer.toLowerCase() !== 'unknown' ? port.manufacturer : 'USB Serial Device');

                    const isBle = port.path.startsWith('ble://');
                    return (
                      <button
                        key={port.path}
                        onClick={() => { onConnect && onConnect(port.path); setShowPortMenu(false); }}
                        className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition-colors flex items-center justify-between gap-2 border-0 cursor-pointer ${
                          isSelected
                            ? 'bg-primary/20 text-primary font-bold'
                            : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isSelected ? 'bg-primary animate-pulse' : (isBle ? 'bg-cyan-400' : 'bg-emerald-400')}`} />
                          <div className="truncate">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-sans font-medium text-white">{isBle ? `BLE - ${port.path.replace(/^ble:\/\//, '')}` : port.path}</span>
                              <span className={`text-[9px] px-1 py-0.2 rounded font-sans ${isBle ? 'bg-cyan-500/20 text-cyan-300' : 'bg-emerald-500/15 text-emerald-400'}`}>
                                {isBle ? 'BLE' : 'USB'}
                              </span>
                            </div>
                            <div className="text-[10px] text-zinc-400 truncate">{displayName}</div>
                          </div>
                        </div>
                        {isSelected && (
                          <span className="material-symbols-outlined text-[14px] text-primary shrink-0">check</span>
                        )}
                      </button>
                    );
                  })
                )}

                {physicalPorts.length > 0 && virtualPorts.length > 0 && (
                  <div className="pt-1 mt-1 border-t border-white/[0.06]">
                    <div className="px-2 py-0.5 text-[9px] font-bold text-zinc-500 uppercase tracking-wider">
                      Other Ports ({virtualPorts.length})
                    </div>
                    {virtualPorts.map(port => {
                      const isSelected = connectedPort === port.path;
                      return (
                        <button
                          key={port.path}
                          onClick={() => { onConnect && onConnect(port.path); setShowPortMenu(false); }}
                          className={`w-full text-left px-2 py-1 rounded text-[11px] transition-colors flex items-center justify-between gap-2 opacity-60 hover:opacity-100 border-0 cursor-pointer ${
                            isSelected ? 'bg-white/10 text-white font-semibold' : 'text-zinc-400 hover:bg-white/5'
                          }`}
                        >
                          <span className="font-sans">{port.path}</span>
                          <span className="text-[9px] text-zinc-500 truncate max-w-[120px]">{port.manufacturer || 'System Serial'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>

        {/* Baud Rate Selector Dropdown (Hidden for Wireless BLE) */}
        {!isBlePort && (
          <PopoverPrimitive.Root open={showBaudMenu} onOpenChange={setShowBaudMenu}>
            <PopoverPrimitive.Anchor asChild>
              <div className="relative shrink-0" ref={baudMenuRef}>
                <InlineTooltip label={isMonitoring ? `Active Baud: ${baudRate}` : "Select Baud Rate"} side="bottom">
                  <button
                    onClick={() => !isMonitoring && setShowBaudMenu(!showBaudMenu)}
                    disabled={isMonitoring}
                    className={`flex items-center gap-1.5 px-2.5 h-7 rounded bg-white/[0.05] hover:bg-white/[0.09] active:bg-white/[0.13] transition-all text-xs text-text-primary ${isMonitoring ? 'opacity-50 cursor-not-allowed' : ''} font-sans font-medium border-0 cursor-pointer`}
                  >
                    {isAutoBaud ? (
                      <div className="flex items-center gap-1 text-primary">
                        <span className="material-symbols-outlined text-[13px]">auto_awesome</span>
                        <span className="font-semibold text-xs font-sans">Auto</span>
                      </div>
                    ) : (
                      <span className="font-sans text-primary font-semibold text-xs">{baudRate}</span>
                    )}
                    <span className={`material-symbols-outlined text-xs text-zinc-400 transition-transform duration-200 ${showBaudMenu ? 'rotate-180' : ''}`}>expand_more</span>
                  </button>
                </InlineTooltip>
              </div>
            </PopoverPrimitive.Anchor>

            <PopoverPrimitive.Portal>
              <PopoverPrimitive.Content
                side="bottom"
                align="start"
                sideOffset={6}
                collisionPadding={12}
                className="z-[9999] w-48 bg-panel border-0 rounded-2xl shadow-2xl shadow-black/90 py-1 max-h-64 flex flex-col animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 outline-none select-none"
              >
                <div className="px-3 py-1.5 text-[9px] font-bold text-zinc-400 uppercase tracking-wider border-b border-white/[0.06] shrink-0 flex items-center justify-between">
                  <span>Baud Rate</span>
                  <span className="text-[10px] text-zinc-500 font-sans">bps</span>
                </div>
                <div className="overflow-y-auto custom-scrollbar flex-1 p-1 space-y-0.5">
                  {BAUD_OPTIONS.map(rate => {
                    const isSelected = rate === 'Auto' ? isAutoBaud : baudRate === rate;
                    return (
                      <button
                        key={String(rate)}
                        onClick={() => { onBaudChange && onBaudChange(rate); setShowBaudMenu(false); }}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs transition-colors font-sans border-0 cursor-pointer ${
                          isSelected
                            ? 'bg-primary/20 text-primary font-bold'
                            : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                        }`}
                      >
                        {rate === 'Auto' ? (
                          <div className="flex items-center gap-1.5 font-sans font-medium text-primary">
                            <span className="material-symbols-outlined text-[14px]">auto_awesome</span>
                            <span>Auto Detect</span>
                          </div>
                        ) : (
                          <span>{rate}</span>
                        )}
                        {isSelected ? (
                          <span className="material-symbols-outlined text-[14px] text-primary">check</span>
                        ) : rate === 'Auto' ? (
                          <span className="text-[9px] font-sans px-1.5 py-0.2 rounded bg-primary/20 text-primary font-bold">SMART</span>
                        ) : POPULAR_BAUD_RATES.has(rate as number) ? (
                          <span className="text-[9px] font-sans px-1.5 py-0.2 rounded bg-white/5 text-zinc-400">Default</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
          </PopoverPrimitive.Root>
        )}

        {/* Connect / Disconnect Action */}
        <InlineTooltip label={isMonitoring ? "Disconnect" : "Connect"} side="bottom">
          <button
            onClick={handleConnectClick}
            disabled={!connectedPort && primaryPorts.length === 0}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all shrink-0 cursor-pointer border-0 ${
              isMonitoring
                ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                : 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-40 disabled:pointer-events-none'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">{isMonitoring ? 'link_off' : 'link'}</span>
          </button>
        </InlineTooltip>

        {/* Pause / Resume Button */}
        {isMonitoring && (
          <InlineTooltip label={isSerialPaused ? `Resume (+${pausedCount})` : "Pause"} side="bottom">
            <button
              onClick={onTogglePause}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all shrink-0 cursor-pointer border-0 ${
                isSerialPaused
                  ? 'bg-amber-500/25 text-amber-300'
                  : 'text-zinc-400 hover:text-white bg-white/[0.05] hover:bg-white/[0.09]'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">
                {isSerialPaused ? 'play_arrow' : 'pause'}
              </span>
            </button>
          </InlineTooltip>
        )}

        {/* Auto Scroll Toggle */}
        {isMonitoring && (
          <InlineTooltip label={autoScrollLocked ? "Enable Auto-scroll" : "Pause Auto-scroll"} side="bottom">
            <button
              onClick={onToggleAutoScroll}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all shrink-0 cursor-pointer border-0 ${
                autoScrollLocked
                  ? 'bg-amber-500/25 text-amber-300'
                  : 'text-zinc-400 hover:text-white bg-white/[0.05] hover:bg-white/[0.09]'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">{autoScrollLocked ? 'vertical_align_center' : 'vertical_align_bottom'}</span>
            </button>
          </InlineTooltip>
        )}
      </div>

      <div className="flex-1" />

      {/* Right Cluster: Compact Utilities & Action Dock */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Record Logs Button */}
        <InlineTooltip label={isRecording ? `Stop Recording (${recordedCount})` : "Record Logs"} side="bottom">
          <button
            onClick={onToggleRecording}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all shrink-0 cursor-pointer border-0 relative ${
              isRecording
                ? 'bg-rose-500/25 text-rose-300'
                : 'text-zinc-400 hover:text-white bg-white/[0.05] hover:bg-white/[0.09]'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">fiber_manual_record</span>
            {isRecording && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping" />
            )}
          </button>
        </InlineTooltip>

        {/* Send to AI Button */}
        <InlineTooltip label="Send to Arc AI" side="bottom">
          <button
            onClick={onSendToAi}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-primary bg-primary/15 hover:bg-primary/25 transition-all shrink-0 cursor-pointer border-0"
          >
            <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
          </button>
        </InlineTooltip>

        {/* Serial Options Dock Popover Menu */}
        <PopoverPrimitive.Root open={showToolsMenu} onOpenChange={setShowToolsMenu}>
          <PopoverPrimitive.Anchor asChild>
            <div className="relative shrink-0" ref={toolsMenuRef}>
              <InlineTooltip label="Options" side="bottom">
                <button
                  onClick={() => setShowToolsMenu(prev => !prev)}
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all shrink-0 cursor-pointer border-0 ${
                    showToolsMenu
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-white bg-white/[0.05] hover:bg-white/[0.09]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">more_vert</span>
                </button>
              </InlineTooltip>
            </div>
          </PopoverPrimitive.Anchor>

          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              className="z-[9999] w-52 bg-panel border-0 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.85)] p-1.5 flex flex-col gap-1 select-none animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 font-sans text-xs outline-none"
            >
              <div className="px-2.5 py-1 text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                Serial Options
              </div>

              {/* Timestamp Toggle */}
              <button
                type="button"
                onClick={onToggleTimestamps}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer border-0"
              >
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[16px] text-cyan-400">schedule</span>
                  <span>Timestamps</span>
                </div>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${showTimestamps ? 'bg-cyan-500/20 text-cyan-400' : 'bg-white/5 text-zinc-500'}`}>
                  {showTimestamps ? 'ON' : 'OFF'}
                </span>
              </button>

              {/* Hide USBP Telemetry Toggle */}
              {onToggleHideUsbp && (
                <button
                  type="button"
                  onClick={onToggleHideUsbp}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer border-0"
                >
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[16px] text-slate-300">filter_alt</span>
                    <span>Hide USBP (&gt;key:val)</span>
                  </div>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${hideUsbpTelemetry ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/5 text-zinc-500'}`}>
                    {hideUsbpTelemetry ? 'ON' : 'OFF'}
                  </span>
                </button>
              )}

              {/* Copy All Logs */}
              <button
                type="button"
                onClick={() => { onCopyAllLogs(); setShowToolsMenu(false); }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer border-0"
              >
                <span className="material-symbols-outlined text-[16px] text-blue-400">content_copy</span>
                <span>Copy All Logs</span>
              </button>

              {/* Export Logs */}
              <button
                type="button"
                onClick={() => { onExportLogsSingle(); setShowToolsMenu(false); }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer border-0"
              >
                <span className="material-symbols-outlined text-[16px] text-emerald-400">download</span>
                <span>Export Logs (.txt)</span>
              </button>

              {supportsHardwareReset && (
                <>
                  <div className="w-full h-[1px] bg-white/[0.06] my-0.5" />
                  <button
                    type="button"
                    onClick={() => {
                      onHardwareReset();
                      setShowToolsMenu(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 text-zinc-300 hover:text-amber-300 hover:bg-white/[0.08] transition-colors cursor-pointer border-0"
                  >
                    <span className={`material-symbols-outlined text-[16px] text-amber-400 ${isResetting ? 'animate-spin' : ''}`}>restart_alt</span>
                    <span>Reset Board (DTR/RTS)</span>
                  </button>
                </>
              )}
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
      </div>
    </div>
  );
};
