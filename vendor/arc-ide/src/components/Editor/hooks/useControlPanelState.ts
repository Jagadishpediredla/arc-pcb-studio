import { useState, useRef, useEffect, useCallback } from 'react';
import { listControlPanelsFromProject } from '../../../services/controlPanelFile';
import { onArcEvent } from '../../../services/events/arcEvents';

interface UseControlPanelStateProps {
  projectPath?: string | null;
  isActive: boolean;
}

export function useControlPanelState({
  projectPath,
  isActive
}: UseControlPanelStateProps) {
  const [availablePanels, setAvailablePanels] = useState<string[]>([]);
  const [selectedPanel, setSelectedPanel] = useState<string>('control_panel.html');
  const [isLoadingPanel, setIsLoadingPanel] = useState(false);
  const [panelRevision, setPanelRevision] = useState(0);

  const panelCacheRef = useRef<Map<string, string>>(new Map());
  const panelStateMapRef = useRef<Map<string, any>>(new Map());
  const prevProjectPathRef = useRef(projectPath);
  const selectedPanelRef = useRef(selectedPanel);
  selectedPanelRef.current = selectedPanel;
  const listRequestRef = useRef(0);
  const pendingWrites = useRef(new Set<string>());
  const writeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync available panels & active panel to window for AI Agent context
  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).__arcAvailableControlPanels__ = availablePanels;
    (window as any).__arcSelectedControlPanel__ = selectedPanel;
  }, [availablePanels, selectedPanel]);

  // Clear cache on project change
  useEffect(() => {
    if (projectPath !== prevProjectPathRef.current) {
      panelCacheRef.current.clear();
      prevProjectPathRef.current = projectPath;
    }
  }, [projectPath]);

  // Discover panels inside others/control_panels
  const loadPanels = useCallback(async () => {
    if (!projectPath) return;
    const request = ++listRequestRef.current;
    try {
      const panels = await listControlPanelsFromProject(projectPath);
      if (request !== listRequestRef.current) return;
      setAvailablePanels(previous =>
        previous.length === panels.length && previous.every((panel, index) => panel === panels[index])
          ? previous : panels
      );
      if (panels.length > 0 && !panels.includes(selectedPanelRef.current)) {
        setSelectedPanel(panels[0]);
      }
    } catch (e) {
      console.error('[ControlPanel] Error loading panels list:', e);
    }
  }, [projectPath]);

  useEffect(() => {
    if (isActive) void loadPanels();
    return () => { listRequestRef.current++; };
  }, [projectPath, isActive, loadPanels]);

  // Invalidate cache on file edit
  useEffect(() => {
    if (!projectPath) return;
    const handleFileChange = (paths?: string[]) => {
      if (paths) {
        const panels = paths.map((path: string) => path.replace(/\\/g, '/'))
          .filter((path: string) => /(?:^|\/)control_panels\/[^/]+\.html?$/i.test(path));
        if (!panels.length) return;
        const names = panels.map((path: string) => path.split('/').pop());
        for (const name of names) panelCacheRef.current.delete(name);
        if (names.includes(selectedPanel)) setPanelRevision(revision => revision + 1);
      } else {
        panelCacheRef.current.clear();
        setPanelRevision(revision => revision + 1);
      }
      if (isActive) void loadPanels();
    };
    const offNativeChange = onArcEvent('native-file-change', detail => handleFileChange(detail?.paths));
    const offAgentChange = onArcEvent('ai-file-edit', detail => handleFileChange(detail?.path ? [detail.path] : undefined));
    return () => {
      offNativeChange();
      offAgentChange();
    };
  }, [projectPath, isActive, selectedPanel, loadPanels]);

  // Listen for panel selection switch
  useEffect(() => {
    const handleSelectPanel = (e: Event) => {
      const { fileName } = (e as CustomEvent).detail || {};
      if (fileName) setSelectedPanel(fileName);
    };
    window.addEventListener('arc-select-control-panel' as any, handleSelectPanel);
    return () => window.removeEventListener('arc-select-control-panel' as any, handleSelectPanel);
  }, []);

  const getSavedPanelState = useCallback(
    (panelName: string) => {
      const key = `${projectPath || 'default'}::${panelName}`;
      if (panelStateMapRef.current.has(key)) {
        return panelStateMapRef.current.get(key);
      }
      try {
        const raw = localStorage.getItem(`arc_ide_cp_state::${key}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          panelStateMapRef.current.set(key, parsed);
          return parsed;
        }
      } catch (_) {}
      return null;
    },
    [projectPath]
  );

  const flushPanelState = useCallback(() => {
    if (writeTimer.current !== null) clearTimeout(writeTimer.current);
    writeTimer.current = null;
    for (const key of pendingWrites.current) {
      try {
        localStorage.setItem(`arc_ide_cp_state::${key}`, JSON.stringify(panelStateMapRef.current.get(key)));
      } catch (_) {}
    }
    pendingWrites.current.clear();
  }, []);

  useEffect(() => {
    window.addEventListener('pagehide', flushPanelState);
    return () => {
      window.removeEventListener('pagehide', flushPanelState);
      flushPanelState();
    };
  }, [flushPanelState]);

  const savePanelStateToStore = useCallback(
    (panelName: string, state: any) => {
      if (!state || typeof state !== 'object') return;
      const key = `${projectPath || 'default'}::${panelName}`;
      const prev = panelStateMapRef.current.get(key) || { inputs: {}, telemetry: {}, customState: {} };
      const merged = {
        inputs: { ...(prev.inputs || {}), ...(state.inputs || {}) },
        telemetry: { ...(prev.telemetry || {}), ...(state.telemetry || {}) },
        customState: { ...(prev.customState || {}), ...(state.customState || {}) },
        scrollY: state.scrollY !== undefined ? state.scrollY : prev.scrollY
      };
      panelStateMapRef.current.set(key, merged);
      pendingWrites.current.add(key);
      if (writeTimer.current === null) writeTimer.current = setTimeout(flushPanelState, 350);
    },
    [projectPath, flushPanelState]
  );

  return {
    availablePanels,
    selectedPanel,
    setSelectedPanel,
    isLoadingPanel,
    setIsLoadingPanel,
    panelRevision,
    panelCacheRef,
    getSavedPanelState,
    savePanelStateToStore
  };
}
