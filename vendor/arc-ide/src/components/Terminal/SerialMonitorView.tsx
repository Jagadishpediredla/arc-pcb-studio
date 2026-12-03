import React, { useState, useCallback } from 'react';
import { serialService } from '../../services/SerialService';
import {
  SerialMonitorViewProps,
  globalIdeSerialSession
} from './serialMonitorTypes';
import { useSerialStream } from './hooks/useSerialStream';
import { SerialControlBar } from './SerialControlBar';
import { CrashNotificationBanner } from './CrashNotificationBanner';
import { SerialLogCanvas } from './SerialLogCanvas';
import { SerialInputBar } from './SerialInputBar';

// Re-export types for backward compatibility
export type { DetectedPortItem, SerialMonitorViewProps } from './serialMonitorTypes';

export const SerialMonitorView: React.FC<SerialMonitorViewProps> = ({
  connectedPort,
  isMonitoring,
  baudRate,
  detectedPorts = [],
  onConnect,
  onBaudChange,
  onToggleMonitor,
  onContextMenu,
  onMouseUp
}) => {
  const [lineEnding, setLineEnding] = useState<string>(() => globalIdeSerialSession.lineEnding);

  const {
    logs,
    isSerialPaused,
    handleTogglePause,
    pausedCount,
    showTimestamps,
    handleToggleTimestamps,
    hideUsbpTelemetry,
    handleToggleHideUsbp,
    appendTxEcho,
    stripTimestampRegex,
    autoScrollLocked,
    setAutoScrollLocked,
    isRecording,
    handleToggleRecording,
    recordedCount,
    isResetting,
    handleHardwareReset,
    handleCopyAllLogs,
    handleExportLogsSingle,
    handleSendToAi,
    detectedCrash,
    setDetectedCrash,
    bleStatusTrigger
  } = useSerialStream({
    connectedPort,
    isMonitoring
  });

  const handleSendCommand = useCallback(
    async (cmdWithEnding: string) => {
      if (!connectedPort) return;
      appendTxEcho(cmdWithEnding);
      await serialService.send(cmdWithEnding, connectedPort, {
        source: 'monitor',
        lineEnding: 'none',
        dedupeWindowMs: 50
      });
    },
    [connectedPort, appendTxEcho]
  );

  return (
    <div className="w-full h-full flex flex-col min-w-0 overflow-hidden bg-app">
      {/* Top Toolbar Header */}
      <SerialControlBar
        connectedPort={connectedPort}
        isMonitoring={isMonitoring}
        baudRate={baudRate}
        detectedPorts={detectedPorts}
        bleStatusTrigger={bleStatusTrigger}
        onConnect={onConnect}
        onBaudChange={onBaudChange}
        onToggleMonitor={onToggleMonitor}
        isSerialPaused={isSerialPaused}
        onTogglePause={handleTogglePause}
        pausedCount={pausedCount}
        autoScrollLocked={autoScrollLocked}
        onToggleAutoScroll={() => setAutoScrollLocked(!autoScrollLocked)}
        isRecording={isRecording}
        onToggleRecording={handleToggleRecording}
        recordedCount={recordedCount}
        onSendToAi={handleSendToAi}
        showTimestamps={showTimestamps}
        onToggleTimestamps={handleToggleTimestamps}
        hideUsbpTelemetry={hideUsbpTelemetry}
        onToggleHideUsbp={handleToggleHideUsbp}
        onCopyAllLogs={handleCopyAllLogs}
        onExportLogsSingle={handleExportLogsSingle}
        isResetting={isResetting}
        onHardwareReset={handleHardwareReset}
      />

      {/* MCU Crash / Panic Inspector Banner */}
      <CrashNotificationBanner
        crash={detectedCrash}
        onDismiss={() => setDetectedCrash(null)}
      />

      {/* Scrollable Logs Container */}
      <SerialLogCanvas
        logs={logs}
        showTimestamps={showTimestamps}
        stripTimestampRegex={stripTimestampRegex}
        autoScrollLocked={autoScrollLocked}
        isSerialPaused={isSerialPaused}
        onContextMenu={onContextMenu}
        onMouseUp={onMouseUp}
      />

      {/* Sticky Bottom Command Input Bar */}
      <SerialInputBar
        isMonitoring={isMonitoring}
        lineEnding={lineEnding}
        setLineEnding={setLineEnding}
        onSendCommand={handleSendCommand}
      />
    </div>
  );
};
