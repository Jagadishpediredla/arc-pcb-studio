import { useState, useEffect, useRef, useCallback } from 'react';
import { arcToast } from '../../../utils/toast';
import { serialService, portsMatch } from '../../../services/SerialService';
import { usbpBridge } from '../../../services/adk/usbp_bridge';

interface UseControlPanelBridgeProps {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  isActive: boolean;
  selectedPanel: string;
  activePort?: string | null;
  baudRate?: number | string;
  monitorOpen: boolean;
  savePanelStateToStore: (panelName: string, state: any) => void;
  setIsInspectMode: (val: boolean) => void;
  onAutoRecover?: () => void;
}

export function useControlPanelBridge({
  iframeRef,
  isActive,
  selectedPanel,
  activePort,
  baudRate,
  monitorOpen,
  savePanelStateToStore,
  setIsInspectMode,
  onAutoRecover
}: UseControlPanelBridgeProps) {
  const [telemetryIsFresh, setTelemetryIsFresh] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const telemetryStaleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPanelError = useCallback(() => setPanelError(null), []);

  useEffect(() => {
    setPanelError(null);
  }, [selectedPanel]);

  useEffect(() => {
    return () => {
      if (telemetryStaleTimerRef.current) {
        clearTimeout(telemetryStaleTimerRef.current);
      }
    };
  }, []);

  const syncConnectionState = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const resolvedPort = activePort || serialService.port || null;
    const resolvedBaud =
      (resolvedPort ? serialService.getSessionBaud(resolvedPort) : null) ||
      (typeof baudRate === 'number' ? baudRate : Number(baudRate) || 115200);

    win.postMessage(
      {
        type: 'arc-connection-state',
        connected: monitorOpen,
        port: resolvedPort,
        baud: resolvedBaud,
        streaming: monitorOpen && telemetryIsFresh
      },
      '*'
    );

    if (monitorOpen && resolvedPort) {
      const reg = usbpBridge.getRegistry(resolvedPort);
      const now = Date.now();
      for (const [k, v] of Object.entries(reg)) {
        const meta = usbpBridge.getMetadata(k, resolvedPort);
        win.postMessage({ type: 'usbp-telemetry', key: k, value: v, meta, timestamp: now }, '*');
      }
    }
  }, [iframeRef, activePort, baudRate, monitorOpen, telemetryIsFresh]);

  useEffect(() => {
    syncConnectionState();
  }, [syncConnectionState]);

  // Relay messages FROM sandbox iframe to IDE
  useEffect(() => {
    if (!isActive) return;

    const handle = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;

      const { type, key, val, value, command, message } = event.data || {};
      if (type === 'usbp-cmd' || type === 'usbp-command') {
        const resolvedKey =
          key ??
          (typeof command === 'string' && command.startsWith('#')
            ? command.slice(1).split(':')[0]
            : undefined);
        const resolvedValue =
          value ??
          val ??
          (typeof command === 'string' && command.includes(':')
            ? command.split(':').slice(1).join(':')
            : undefined);
        const targetPort = activePort || serialService.port || undefined;
        if (!targetPort) {
          arcToast.error('No serial port connected');
          return;
        }
        if (resolvedKey !== undefined && resolvedValue !== undefined) {
          window.dispatchEvent(
            new CustomEvent('usbp-cmd-request', {
              detail: { key: resolvedKey, value: resolvedValue, port: targetPort }
            })
          );
        }
      } else if (type === 'list-ports') {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'ports-list', ports: serialService.getSerialMetadata() },
          '*'
        );
      } else if (type === 'usbp-sync-request') {
        syncConnectionState();
        const targetPort = activePort || serialService.port;
        if (monitorOpen && targetPort) {
          void usbpBridge.requestSync(targetPort);
        }
      } else if (type === 'designer-init') {
        window.dispatchEvent(
          new CustomEvent('arc-set-agent-mode', {
            detail: { mode: 'UI_DESIGNER' }
          })
        );
        window.dispatchEvent(
          new CustomEvent('chat-prefill-input', {
            detail: {
              text: 'Please analyze the firmware and build an industrial control panel interface. Apply the thematic design directive to match the project type, and ensure all buttons and displays strictly bind to standard ARC telemetry without breaking the USBP protocol.',
              replace: true
            }
          })
        );
      } else if (type === 'inspect-select') {
        const { tag, id, className, text, selector } = event.data.element || {};
        setIsInspectMode(false);
        iframeRef.current?.contentWindow?.postMessage({ type: 'set-inspect-mode', enabled: false }, '*');

        window.dispatchEvent(
          new CustomEvent('mention-to-ai', {
            detail: {
              type: 'ui-element',
              label: `UI: ${selector}`,
              content: JSON.stringify({ tag, id, className, text, selector }),
              source: 'layout'
            }
          })
        );
        arcToast.success(`Tagged ${selector}`);
      } else if (type === 'RUN_TOOL') {
        const { tool, args } = event.data;
        const ALLOWED_SANDBOX_TOOLS = new Set([
          'usbp_query',
          'get_serial_status',
          'list_ports',
          'read_telemetry_history'
        ]);

        if (!tool || !ALLOWED_SANDBOX_TOOLS.has(tool)) {
          console.warn(`[CP-SECURITY] Blocked unauthorized tool execution from iframe sandbox: ${tool}`);
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: 'TOOL_RESULT',
              data: { error: `Permission denied: Tool '${tool}' is not permitted from sandbox.` }
            },
            '*'
          );
          return;
        }

        window.dispatchEvent(
          new CustomEvent('arc-run-tool', {
            detail: {
              tool,
              args,
              onResult: (data: any) => {
                iframeRef.current?.contentWindow?.postMessage({ type: 'TOOL_RESULT', data }, '*');
              }
            }
          })
        );
      } else if (type === 'arc-agent-prompt') {
        const promptContent =
          event.data?.prompt || 'Make the control panel based on user Arduino code and follow USBP protocol.';
        window.dispatchEvent(
          new CustomEvent('mention-to-ai', {
            detail: {
              type: 'text',
              label: 'USBP Control Panel',
              content: promptContent,
              source: 'control_panel'
            }
          })
        );
        window.dispatchEvent(new CustomEvent('arc-auto-open-command-panel'));
      } else if (type === 'arc-panel-state' && event.data?.state) {
        savePanelStateToStore(selectedPanel, event.data.state);
      } else if (type === 'arc-webgl-context-lost') {
        console.warn('[CP-SANDBOX] WebGL context lost in iframe. Triggering auto-recovery...');
        onAutoRecover?.();
      } else if (type === 'arc-panel-error') {
        const errText = String(event.data?.message || event.data?.error || 'Control panel runtime error');
        console.warn('[CP-SANDBOX-ERROR]', errText);
        setPanelError(errText);
      } else if (type === 'log') {
        console.log('%c[CP-SANDBOX]%c ' + message, 'color:#8B5CF6;font-weight:bold', 'color:inherit');
      } else if (type === 'error') {
        console.error('[CP-SANDBOX-ERROR]', message);
      }
    };

    window.addEventListener('message', handle);
    return () => window.removeEventListener('message', handle);
  }, [activePort, monitorOpen, isActive, selectedPanel, savePanelStateToStore, setIsInspectMode, iframeRef, onAutoRecover, syncConnectionState]);

  // Re-notify iframe on tab activation to resize Three.js canvas & sync connection state
  useEffect(() => {
    if (isActive && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage({ type: 'arc-tab-activated' }, '*');
      syncConnectionState();
    }
  }, [isActive, iframeRef, syncConnectionState]);

  // Relay real-time USBP telemetry INTO the sandbox (only while active & monitoring)
  useEffect(() => {
    if (!isActive || !monitorOpen) {
      if (telemetryStaleTimerRef.current) {
        clearTimeout(telemetryStaleTimerRef.current);
        telemetryStaleTimerRef.current = null;
      }
      return;
    }

    let isFresh = false;
    const handle = (e: Event) => {
      const { key, value, timestamp, port: msgPort, meta } = (e as CustomEvent).detail || {};
      if (msgPort && activePort && !portsMatch(msgPort, activePort)) return;
      if (!isFresh) {
        isFresh = true;
        setTelemetryIsFresh(true);
      }
      if (telemetryStaleTimerRef.current) {
        clearTimeout(telemetryStaleTimerRef.current);
      }
      telemetryStaleTimerRef.current = setTimeout(() => {
        telemetryStaleTimerRef.current = null;
        isFresh = false;
        setTelemetryIsFresh(false);
      }, 2500);
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'usbp-telemetry', key, value, meta, timestamp },
        '*'
      );
    };
    window.addEventListener('usbp-message' as any, handle);

    const handleData = (e: Event) => {
      const { key, value, timestamp, port: msgPort } = (e as CustomEvent).detail || {};
      if (msgPort && activePort && !portsMatch(msgPort, activePort)) return;
      iframeRef.current?.contentWindow?.postMessage({ type: 'CONTROL_DATA', key, value, timestamp }, '*');
    };
    window.addEventListener('control-panel-data' as any, handleData);

    return () => {
      window.removeEventListener('usbp-message' as any, handle);
      window.removeEventListener('control-panel-data' as any, handleData);
      if (telemetryStaleTimerRef.current) {
        clearTimeout(telemetryStaleTimerRef.current);
        telemetryStaleTimerRef.current = null;
      }
    };
  }, [isActive, monitorOpen, activePort, iframeRef]);

  return {
    telemetryIsFresh,
    panelError,
    clearPanelError,
    syncConnectionState
  };
}
