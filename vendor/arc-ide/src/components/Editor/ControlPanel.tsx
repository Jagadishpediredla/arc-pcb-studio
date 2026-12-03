import React, { useEffect, useRef, useState, useCallback } from 'react';
import { AIDesignerState } from '../../types';
import { serialService, portsMatch } from '../../services/SerialService';
import { arcToast } from '../../utils/toast';
import { loadControlPanelFromProject } from '../../services/controlPanelFile';
import { buildControlPanelSrcdoc } from './controlPanelBridge';
import { useControlPanelState } from './hooks/useControlPanelState';
import { useControlPanelBridge } from './hooks/useControlPanelBridge';
import { ControlPanelHeader } from './ControlPanelHeader';
import { syncControlPanelTheme } from './controlPanelTheme';

interface ControlPanelProps {
  isActive: boolean;
  aiCode: AIDesignerState | null;
  connectedPort?: string | null;
  baudRate?: number | string;
  projectPath?: string | null;
  config?: any;
  widgetTemplates?: any;
  onUpdateConfig?: any;
  selectedWidgetId?: any;
  onSelectWidget?: any;
  files?: any;
  activeFile?: any;
}

export const ControlPanel: React.FC<ControlPanelProps> = ({
  isActive,
  aiCode,
  connectedPort,
  baudRate = 'Auto',
  projectPath
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const writtenPanel = useRef<{ frame: HTMLIFrameElement; key: string; doc: string } | null>(null);
  const lastGeneratedCode = useRef<AIDesignerState | null>(null);
  const syncTheme = useCallback(() => syncControlPanelTheme(iframeRef.current), []);
  useEffect(() => {
    window.addEventListener('arc-theme-changed', syncTheme);
    return () => window.removeEventListener('arc-theme-changed', syncTheme);
  }, [syncTheme]);
  const [port, setPort] = useState(connectedPort || '');
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isInspectMode, setIsInspectMode] = useState(false);
  const [detectedPorts, setDetectedPorts] = useState<any[]>([]);

  const {
    availablePanels,
    selectedPanel,
    setSelectedPanel,
    isLoadingPanel,
    setIsLoadingPanel,
    panelRevision,
    panelCacheRef,
    getSavedPanelState,
    savePanelStateToStore
  } = useControlPanelState({
    projectPath,
    isActive
  });

  // Write content directly into persistent iframe
  const writeToIframe = useCallback(
    (doc: string, panelName: string, key: string) => {
      const frame = iframeRef.current;
      if (!frame) return;
      const previous = writtenPanel.current;
      if (previous?.frame === frame && previous.key === key && previous.doc === doc) return;
      const savedState = getSavedPanelState(panelName);
      const stateScript = savedState
        ? `<script>window.__ARC_INITIAL_STATE__ = ${JSON.stringify(savedState).replace(/</g, '\\u003c')};</script>`
        : '';
      const finalDoc =
        stateScript && /<head[^>]*>/i.test(doc)
          ? doc.replace(/<head[^>]*>/i, head => head + stateScript)
          : `${stateScript}${doc}`;
      frame.srcdoc = finalDoc;
      writtenPanel.current = { frame, key, doc };
    },
    [getSavedPanelState]
  );

  const handleReloadPanel = useCallback(async () => {
    if (!selectedPanel) return;
    writtenPanel.current = null;
    panelCacheRef.current.delete(selectedPanel);
    setIsLoadingPanel(true);
    try {
      const code = projectPath ? await loadControlPanelFromProject(projectPath, selectedPanel) : null;
      const doc = buildControlPanelSrcdoc(code || aiCode);
      panelCacheRef.current.set(selectedPanel, doc);
      const panelKey = `${projectPath || ''}::${selectedPanel}::${Date.now()}`;
      writeToIframe(doc, selectedPanel, panelKey);
      arcToast.success('Control panel refreshed');
    } catch (err) {
      console.error('[ControlPanel] Failed to reload panel:', err);
      arcToast.error('Failed to reload panel');
    } finally {
      setIsLoadingPanel(false);
    }
  }, [selectedPanel, projectPath, aiCode, writeToIframe, panelCacheRef, setIsLoadingPanel]);

  const activePort = connectedPort || port || '';

  const {
    telemetryIsFresh,
    panelError,
    clearPanelError,
    syncConnectionState
  } = useControlPanelBridge({
    iframeRef,
    isActive,
    selectedPanel,
    activePort,
    baudRate,
    monitorOpen,
    savePanelStateToStore,
    setIsInspectMode,
    onAutoRecover: handleReloadPanel
  });

  useEffect(() => {
    if (!isActive || !selectedPanel) return;
    const panelKey = `${projectPath || ''}::${selectedPanel}`;
    const cache = panelCacheRef.current;
    if (aiCode && lastGeneratedCode.current !== aiCode) {
      lastGeneratedCode.current = aiCode;
      cache.set(selectedPanel, buildControlPanelSrcdoc(aiCode));
    }
    const cached = cache.get(selectedPanel);
    if (cached !== undefined) {
      writeToIframe(cached, selectedPanel, panelKey);
      setIsLoadingPanel(false);
      return;
    }
    let cancelled = false;
    setIsLoadingPanel(true);
    const loadPanel = async () => {
      try {
        const code = projectPath ? await loadControlPanelFromProject(projectPath, selectedPanel) : null;
        if (cancelled) return;
        const doc = buildControlPanelSrcdoc(code);
        cache.set(selectedPanel, doc);
        writeToIframe(doc, selectedPanel, panelKey);
      } catch (err) {
        if (!cancelled) console.error('[ControlPanel] Failed to load panel:', selectedPanel, err);
      } finally {
        if (!cancelled) setIsLoadingPanel(false);
      }
    };
    void loadPanel();
    return () => { cancelled = true; };
  }, [aiCode, isActive, panelRevision, projectPath, selectedPanel, writeToIframe, panelCacheRef, setIsLoadingPanel]);

  // Load initial ports
  useEffect(() => {
    setDetectedPorts(serialService.getSerialMetadata());
  }, []);

  // Sync port state with prop
  useEffect(() => {
    if (connectedPort !== undefined) {
      setPort(connectedPort || '');
      setMonitorOpen(serialService.isActive(connectedPort));
    }
  }, [connectedPort]);

  // Listen for board events
  useEffect(() => {
    const handleBoardEvent = () => {
      setDetectedPorts(serialService.getSerialMetadata());
    };
    window.addEventListener('board-event' as any, handleBoardEvent);
    return () => window.removeEventListener('board-event' as any, handleBoardEvent);
  }, []);

  // Sync with SerialService global state
  useEffect(() => {
    const handleMonitorState = (event: Event) => {
      const detail = (event as CustomEvent).detail as { port?: string; isOpen?: boolean };
      if (!detail?.port) return;
      if (portsMatch(detail.port, connectedPort || port)) {
        setMonitorOpen(!!detail.isOpen);
      }
    };
    window.addEventListener('serial-monitor-state' as any, handleMonitorState);
    return () => window.removeEventListener('serial-monitor-state' as any, handleMonitorState);
  }, [connectedPort, port]);

  const handleSerialToggle = async () => {
    const targetPort = connectedPort || port;
    let activePort = targetPort;
    if (!activePort && detectedPorts.length > 0) {
      activePort = detectedPorts[0].port;
      setPort(activePort);
    } else if (!activePort) {
      arcToast.error('No USB device detected. Please connect your hardware.');
      return;
    }

    if (serialService.isActive(activePort)) {
      try {
        await serialService.disconnect('ui-control-panel', activePort);
        arcToast.success('Disconnected from hardware');
      } catch (err: any) {
        arcToast.error('Failed to disconnect');
      }
    } else {
      setIsConnecting(true);
      arcToast.info(`Connecting to ${activePort}...`);
      try {
        const result = await serialService.connect(activePort, Number(baudRate) || 115200, 'ui-control-panel');
        arcToast.dismiss();
        if (result.success) {
          arcToast.success(`Connected to ${activePort}`);
        } else {
          arcToast.error(result.error || 'Connection failed');
        }
      } catch (err: any) {
        arcToast.dismiss();
        arcToast.error(err.message || 'Connection failed');
      } finally {
        setIsConnecting(false);
      }
    }
  };

  const content = (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-app relative h-full">
      <ControlPanelHeader
        selectedPanel={selectedPanel}
        setSelectedPanel={setSelectedPanel}
        availablePanels={availablePanels}
        isInspectMode={isInspectMode}
        onToggleInspect={() => {
          const newMode = !isInspectMode;
          setIsInspectMode(newMode);
          iframeRef.current?.contentWindow?.postMessage({ type: 'set-inspect-mode', enabled: newMode }, '*');
          if (newMode) arcToast.info('Inspector Mode Active: Click any UI element');
        }}
        onReloadPanel={handleReloadPanel}
        monitorOpen={monitorOpen}
        telemetryIsFresh={telemetryIsFresh}
        connectedPort={activePort || connectedPort}
        baudRate={baudRate}
        isConnecting={isConnecting}
        onToggleSerial={handleSerialToggle}
      />

      <div className="flex-1 min-h-0 relative overflow-hidden p-2 flex items-center justify-center">
        {!aiCode && !isLoadingPanel && (
          <div
            className="absolute inset-0 pointer-events-none z-0"
            style={{
              backgroundImage: 'radial-gradient(rgb(var(--primary-rgb) / 0.08) 1px, transparent 1px)',
              backgroundSize: '28px 28px'
            }}
          />
        )}

        <div className="w-full h-full relative rounded-xl overflow-hidden shadow-panel bg-app z-10 flex flex-col border-0">
          {isLoadingPanel && (
            <div className="absolute top-0 left-0 right-0 h-[2px] z-20 overflow-hidden rounded-t-xl">
              <div
                className="h-full bg-gradient-to-r from-transparent via-primary to-transparent"
                style={{ animation: 'cpShimmer 1s ease-in-out infinite', width: '40%' }}
              />
              <style>{`@keyframes cpShimmer{0%{transform:translateX(-150%)}100%{transform:translateX(350%)}}`}</style>
            </div>
          )}
          {panelError && (
            <div className="absolute top-3 left-3 right-3 z-30 flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-card shadow-card border-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-rose-400 shrink-0" />
                <span className="text-xs text-text-primary truncate">{panelError}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => { clearPanelError(); void handleReloadPanel(); }}
                  className="px-2.5 py-1 rounded-lg bg-elevated hover:bg-elevated-hover text-[11px] font-semibold text-text-primary border-0 cursor-pointer"
                >
                  Reload
                </button>
                <button
                  type="button"
                  onClick={clearPanelError}
                  className="p-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated border-0 cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <span className="material-symbols-outlined text-[15px]">close</span>
                </button>
              </div>
            </div>
          )}
          <iframe
            ref={iframeRef}
            onLoad={() => {
              syncTheme();
              syncConnectionState();
            }}
            className="w-full h-full border-none block bg-transparent"
            sandbox="allow-scripts allow-forms allow-modals allow-same-origin"
            aria-label="AI Control Panel Canvas"
          />
        </div>
      </div>
    </div>
  );

  return content;
};
