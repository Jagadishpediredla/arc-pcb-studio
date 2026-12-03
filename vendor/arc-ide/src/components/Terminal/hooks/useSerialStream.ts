import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { serialService, portsMatch } from '../../../services/SerialService';
import { localADK } from '../../../services/local_adk';
import { arcToast } from '../../../utils/toast';
import { redactSecrets } from '../../../utils/security';
import { resolveUserHomeDir } from '../../../utils/lifecycleDisposable';
import { CrashInfo, globalIdeSerialSession } from '../serialMonitorTypes';
import { processSerialBatchHybrid } from '../../../services/rustComputeBridge';

interface UseSerialStreamProps {
  connectedPort: string | null;
  isMonitoring: boolean;
}

export function useSerialStream({ connectedPort, isMonitoring }: UseSerialStreamProps) {
  const [logs, setLogs] = useState<string[]>(() => globalIdeSerialSession.logs);
  const [isSerialPaused, setIsSerialPaused] = useState<boolean>(() => globalIdeSerialSession.isSerialPaused);
  const [timestampMode, setTimestampMode] = useState<'time' | 'delta' | 'iso' | 'none'>(() => globalIdeSerialSession.timestampMode);
  const [showTimestamps, setShowTimestamps] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem('arc_serial_show_timestamps');
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  const stripTimestampRegex = useMemo(
    () => /^\[\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]m)?\]\s*|^\[\+\d+ms\]\s*|^\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/i,
    []
  );

  const [hideUsbpTelemetry, setHideUsbpTelemetry] = useState<boolean>(() => {
    try {
      return localStorage.getItem('arc_serial_hide_usbp') === 'true';
    } catch {
      return false;
    }
  });
  const [pausedCount, setPausedCount] = useState(0);
  const [recordedCount, setRecordedCount] = useState(0);
  const [autoScrollLocked, setAutoScrollLocked] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isBootloaderPulsing, setIsBootloaderPulsing] = useState(false);
  const [detectedCrash, setDetectedCrash] = useState<CrashInfo | null>(null);
  const [bleStatusTrigger, setBleStatusTrigger] = useState(0);

  const lastLineTimestamp = useRef<number>(0);
  const pausedLogsBuffer = useRef<string[]>([]);
  const recordedLogsRef = useRef<string[]>([]);
  const isRecordingRef = useRef(isRecording);
  const MAX_DISPLAY_LOGS = 2000;

  // Sync to session cache
  useEffect(() => {
    globalIdeSerialSession.logs = logs;
  }, [logs]);

  useEffect(() => {
    globalIdeSerialSession.isSerialPaused = isSerialPaused;
  }, [isSerialPaused]);

  useEffect(() => {
    globalIdeSerialSession.timestampMode = timestampMode;
  }, [timestampMode]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  // Listen for BLE status changes
  useEffect(() => {
    const handleBleStatus = () => setBleStatusTrigger(prev => prev + 1);
    window.addEventListener('arc-ble-status', handleBleStatus);
    return () => window.removeEventListener('arc-ble-status', handleBleStatus);
  }, []);

  // Display connection and runtime serial errors
  useEffect(() => {
    const handleSerialError = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.error) {
        setLogs(prev => [...prev, `[ERROR] ${detail.error}`]);
      }
    };
    window.addEventListener('serial-error', handleSerialError);
    return () => window.removeEventListener('serial-error', handleSerialError);
  }, []);

  // Clear serial monitor
  useEffect(() => {
    const handleClear = () => {
      setLogs([]);
      globalIdeSerialSession.logs = [];
      pausedLogsBuffer.current = [];
      recordedLogsRef.current = [];
      setPausedCount(0);
      setRecordedCount(0);
      if (connectedPort) {
        serialService.clearBuffer(connectedPort);
      }
    };
    window.addEventListener('arc-clear-serial-monitor', handleClear);
    return () => window.removeEventListener('arc-clear-serial-monitor', handleClear);
  }, [connectedPort]);

  // Hydrate existing shared buffer when monitoring opens or port switches (never lose early boot/control-panel lines)
  const prevPortRef = useRef<string | null>(connectedPort);
  const prevMonitoringRef = useRef(isMonitoring);
  useEffect(() => {
    const portChanged = !portsMatch(prevPortRef.current, connectedPort);
    const justStarted = !prevMonitoringRef.current && isMonitoring;
    if (isMonitoring && connectedPort && (portChanged || (justStarted && logsRef.current.length === 0))) {
      const buffered = serialService.getBufferedLines(connectedPort);
      if (buffered.length > 0) {
        const hydrated = buffered.slice(-MAX_DISPLAY_LOGS);
        setLogs(hydrated);
        globalIdeSerialSession.logs = hydrated;
      } else if (portChanged) {
        setLogs([]);
        globalIdeSerialSession.logs = [];
      }
      pausedLogsBuffer.current = [];
      setPausedCount(0);
      lastLineTimestamp.current = 0;
    }
    prevPortRef.current = connectedPort;
    prevMonitoringRef.current = isMonitoring;
  }, [isMonitoring, connectedPort]);

  const logsRef = useRef(logs);
  logsRef.current = logs;

  // Serial batch event processing accelerated via Rust (strictly FIFO-ordered, unmount-safe)
  useEffect(() => {
    let active = true;
    let batchChain: Promise<void> = Promise.resolve();

    const handleSerialBatch = (event: Event) => {
      if (!isMonitoring || !active) return;

      const detail = (event as CustomEvent).detail as {
        lines: Array<{ port: string; line: string; timestamp: number }>;
      };
      if (!detail?.lines || detail.lines.length === 0) return;

      const relevantLines = connectedPort
        ? detail.lines.filter(l => portsMatch(l.port, connectedPort))
        : detail.lines;
      if (relevantLines.length === 0) return;

      batchChain = batchChain.then(async () => {
        if (!active) return;
        try {
          const res = await processSerialBatchHybrid(
            relevantLines,
            connectedPort,
            timestampMode,
            lastLineTimestamp.current
          );
          if (!active) return;

          if (res.detected_crash) {
            setDetectedCrash({
              type: res.detected_crash.crash_type,
              summary: res.detected_crash.summary,
              backtrace: redactSecrets(logsRef.current.slice(-15).join('\n') + '\n' + res.detected_crash.summary),
              timestamp: Date.now()
            });
          }

          lastLineTimestamp.current = res.last_timestamp;
          const formattedStrings = res.lines.map(l => l.formatted);

          if (isRecordingRef.current) {
            recordedLogsRef.current.push(...formattedStrings);
            // Hysteresis watermark (trim to 50,000 when >55,000) avoids copying a 50k array on every serial batch
            if (recordedLogsRef.current.length > 55_000) {
              recordedLogsRef.current = recordedLogsRef.current.slice(-50_000);
            }
            setRecordedCount(Math.min(recordedLogsRef.current.length, 50_000));
          }

          if (isSerialPaused) {
            pausedLogsBuffer.current.push(...formattedStrings);
            if (pausedLogsBuffer.current.length > MAX_DISPLAY_LOGS + 500) {
              pausedLogsBuffer.current = pausedLogsBuffer.current.slice(-MAX_DISPLAY_LOGS);
            }
            setPausedCount(Math.min(pausedLogsBuffer.current.length, MAX_DISPLAY_LOGS));
          } else {
            setLogs(prev => [...prev, ...formattedStrings].slice(-MAX_DISPLAY_LOGS));
          }
        } catch {
          // Non-fatal formatting failure
        }
      });
    };

    window.addEventListener('serial-lines-batch' as any, handleSerialBatch);
    return () => {
      active = false;
      window.removeEventListener('serial-lines-batch' as any, handleSerialBatch);
    };
  }, [connectedPort, isSerialPaused, timestampMode, isMonitoring]);

  const handleTogglePause = useCallback(() => {
    if (isSerialPaused) {
      if (pausedLogsBuffer.current.length > 0) {
        setLogs(prev => [...prev, ...pausedLogsBuffer.current].slice(-MAX_DISPLAY_LOGS));
        pausedLogsBuffer.current = [];
        setPausedCount(0);
      }
      setIsSerialPaused(false);
    } else {
      setIsSerialPaused(true);
    }
  }, [isSerialPaused]);

  const handleToggleTimestamps = useCallback(() => {
    setShowTimestamps(prev => {
      const next = !prev;
      try {
        localStorage.setItem('arc_serial_show_timestamps', String(next));
      } catch {}
      return next;
    });
  }, []);

  const handleToggleHideUsbp = useCallback(() => {
    setHideUsbpTelemetry(prev => {
      const next = !prev;
      try {
        localStorage.setItem('arc_serial_hide_usbp', String(next));
      } catch {}
      return next;
    });
  }, []);

  const appendTxEcho = useCallback((cmd: string) => {
    const clean = cmd.replace(/[\r\n]+$/g, '');
    if (!clean) return;
    setLogs(prev => [...prev, `[TX] >> ${clean}`].slice(-MAX_DISPLAY_LOGS));
  }, []);

  const handleCopyAllLogs = useCallback(async () => {
    try {
      const textToCopy = logs
        .map(l => (showTimestamps ? l : l.replace(stripTimestampRegex, '')))
        .join('\n');
      await navigator.clipboard.writeText(textToCopy);
      arcToast.success(`Copied ${logs.length} lines to clipboard`);
    } catch (err) {
      console.error('Failed to copy serial logs:', err);
    }
  }, [logs, showTimestamps, stripTimestampRegex]);

  const handleExportLogsSingle = useCallback(() => {
    try {
      const textToExport = logs
        .map(l => (showTimestamps ? l : l.replace(stripTimestampRegex, '')))
        .join('\n');
      const blob = new Blob([textToExport], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `serial_logs_${connectedPort || 'device'}_${Date.now()}.txt`;
      a.click();
      URL.revokeObjectURL(url);
      arcToast.success('Logs exported to .txt');
    } catch (err) {
      console.error('Failed to export serial logs:', err);
    }
  }, [logs, showTimestamps, stripTimestampRegex, connectedPort]);

  const handleToggleRecording = useCallback(() => {
    if (!isRecording) {
      recordedLogsRef.current = [];
      setRecordedCount(0);
      setIsRecording(true);
    } else {
      setIsRecording(false);
      if (recordedLogsRef.current.length > 0) {
        const exportSlice = recordedLogsRef.current.length > 50_000
          ? recordedLogsRef.current.slice(-50_000)
          : recordedLogsRef.current;
        const blob = new Blob([exportSlice.join('\n')], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `serial_recording_${connectedPort || 'port'}_${Date.now()}.txt`;
        a.click();
        URL.revokeObjectURL(url);
      }
    }
  }, [isRecording, connectedPort]);

  const handleHardwareReset = useCallback(async () => {
    if (!connectedPort) return;
    setIsResetting(true);
    setLogs(prev => [...prev, `[HARDWARE] ⚡ Triggering DTR/RTS hardware reset on ${connectedPort}...`]);
    try {
      await serialService.pulseReset(connectedPort);
      setLogs(prev => [...prev, `[HARDWARE] ✅ Hardware reset pulse completed.`]);
    } catch (e: any) {
      setLogs(prev => [...prev, `[HARDWARE] ❌ Reset failed: ${e.message || e}`]);
    } finally {
      setTimeout(() => setIsResetting(false), 500);
    }
  }, [connectedPort]);

  const handleBootloaderPulse = useCallback(async () => {
    if (!connectedPort) return;
    setIsBootloaderPulsing(true);
    setLogs(prev => [...prev, `[HARDWARE] 🔌 Pulsing bootloader entry sequence on ${connectedPort}...`]);
    try {
      await serialService.pulseBootloader(connectedPort);
      setLogs(prev => [...prev, `[HARDWARE] ✅ Bootloader pulse completed.`]);
    } catch (e: any) {
      setLogs(prev => [...prev, `[HARDWARE] ❌ Bootloader pulse failed: ${e.message || e}`]);
    } finally {
      setTimeout(() => setIsBootloaderPulsing(false), 500);
    }
  }, [connectedPort]);

  const handleSendToAi = useCallback(async () => {
    if (logs.length === 0) return;
    const cleanLogs = logs.filter(l => l.trim().length > 0);
    const totalLines = cleanLogs.length;

    if (totalLines <= 12) {
      window.dispatchEvent(
        new CustomEvent('mention-to-ai', {
          detail: {
            type: 'serial',
            content: cleanLogs.join('\n'),
            label: `Serial Logs (${totalLines} lines)`,
            source: 'terminal',
            metadata: { tab: 'serial', totalLines }
          }
        })
      );
      arcToast.success('Serial logs sent to Arc AI');
      return;
    }

    let logPath = '';
    try {
      const homedir = await resolveUserHomeDir();
      if (homedir) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const portSlug = (connectedPort || 'serial').replace(/[^a-zA-Z0-9_-]/g, '_');
        logPath = `${homedir}/.arc/logs/serial_capture_${portSlug}_${ts}.log`;
        await localADK.saveFile(logPath, cleanLogs.join('\n'));
      }
    } catch (err) {
      console.warn('[SerialMonitorView] Failed to write serial dump file:', err);
    }

    const head = cleanLogs.slice(0, 4).join('\n');
    const tail = cleanLogs.slice(-4).join('\n');
    const omitted = totalLines - 8;
    const fileRef = logPath ? `log: ${logPath}` : 'session logs';
    const content = `[Serial Logs | Lines: ${totalLines}${logPath ? ` | Log: ${logPath}` : ''}]\n${head}\n... [${omitted} lines omitted; ${fileRef}] ...\n${tail}`;

    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'serial',
          content,
          label: `Serial Logs (${totalLines} lines)`,
          source: 'terminal',
          metadata: { tab: 'serial', logFile: logPath, totalLines }
        }
      })
    );
    arcToast.success('Serial logs attached');
  }, [logs, connectedPort]);

  const visibleLogs = useMemo(() => {
    if (!hideUsbpTelemetry) return logs;
    return logs.filter(line => {
      const stripped = line.replace(stripTimestampRegex, '').trim();
      return !/^>[^:\s]+:/.test(stripped);
    });
  }, [logs, hideUsbpTelemetry, stripTimestampRegex]);

  return {
    logs: visibleLogs,
    setLogs,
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
    isBootloaderPulsing,
    handleBootloaderPulse,
    handleCopyAllLogs,
    handleExportLogsSingle,
    handleSendToAi,
    detectedCrash,
    setDetectedCrash,
    bleStatusTrigger
  };
}
