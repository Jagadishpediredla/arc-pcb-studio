import type * as THREE from 'three';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CameraPreset,
  ClippingPlaneAxis,
  McadMeasureOutput,
  McadProjectionMode,
} from './Mcad3DViewer';
import type { McadDisplayMode, McadModelStats, McadPartMeta } from './mcadMeshBatcher';
import type { McadDrcReport } from './McadDrcTabPanel';
import type { Cad3dNavMode } from '../../utils/cad3dNavigation';
import type { McadExportFormat } from './mcadExportEngine';
import { executeMcadExport } from './mcadExportEngine';
import {
  ActiveEcadPcbSummary,
  exportActivePcbStepForAgent,
  getActiveEcadPcbSummary,
  importActiveKicadPcbToMcad,
  mentionEnclosureDesignToArc,
} from './mcadEcadBridge';
import { analyzeMcadMetrics, McadMeshMetrics } from './mcadMetricsService';
import { useDownloadManagerStore } from '../../stores/downloadManagerStore';
import { useMcadStore } from '../../stores/mcadStore';
import { buildEnclosureOrchestrationPlan } from '../../services/mcad/mcadRequirementOrchestrator';

const RECENT_FILES_KEY = 'arc_mcad_recent_files';

export function useMcadWorkspaceController(initialModelUrl?: string | null, isActive = true) {
  const [modelUrl, setModelUrl] = useState<string | null>(initialModelUrl || null);
  const [explodedPercent, setExplodedPercent] = useState(0);
  const [explodeGuidesEnabled, setExplodeGuidesEnabled] = useState(true);
  const [displayMode, setDisplayMode] = useState<McadDisplayMode>('shaded-edges');
  const [projectionMode, setProjectionMode] = useState<McadProjectionMode>('perspective');
  const [navMode, setNavMode] = useState<Cad3dNavMode>('rotate');
  const [turntableActive, setTurntableActive] = useState(false);
  const [showStage, setShowStage] = useState(true);
  const [clippingAxis, setClippingAxis] = useState<ClippingPlaneAxis>('none');
  const [clippingOffset, setClippingOffset] = useState(0);
  const [clippingInverted, setClippingInverted] = useState(false);
  const [measureActive, setMeasureActive] = useState(false);
  const [measureClearNonce, setMeasureClearNonce] = useState(0);
  const [measureResult, setMeasureResult] = useState<McadMeasureOutput | null>(null);
  const [cameraTrigger, setCameraTrigger] = useState<{ preset: CameraPreset; direction?: [number, number, number]; nonce: number } | null>(null);
  const [activePreset, setActivePreset] = useState<CameraPreset>('iso');
  const [focusPartTrigger, setFocusPartTrigger] = useState<{ partId: string; nonce: number } | null>(null);

  const [partsOpen, setPartsOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'parts' | 'drc' | 'project'>('parts');
  const [drcReport, setDrcReport] = useState<McadDrcReport | null>(null);
  const [drcLoading, setDrcLoading] = useState(false);
  const [runtimeReady, setRuntimeReady] = useState<boolean | undefined>(undefined);
  const [runtimeInstalling, setRuntimeInstalling] = useState(false);
  const [runtimeStatusLabel, setRuntimeStatusLabel] = useState<string>('');
  const [cadTagDismissed, setCadTagDismissed] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('arc_mcad_ready_tag_dismissed_v1') === '1'; } catch { return false; }
  });
  const handleDismissCadTag = useCallback(() => {
    setCadTagDismissed(true);
    try { localStorage.setItem('arc_mcad_ready_tag_dismissed_v1', '1'); } catch {}
    try { useDownloadManagerStore.getState().dismissJob('mcad'); } catch {}
  }, []);
  const [parts, setParts] = useState<McadPartMeta[]>([]);
  const [hiddenPartIds, setHiddenPartIds] = useState<Set<string>>(new Set());
  const [selectedPart, setSelectedPart] = useState<McadPartMeta | null>(null);
  const [spotlightActive, setSpotlightActive] = useState(false);
  const [hoveredPartInfo, setHoveredPartInfo] = useState<{ part: McadPartMeta; x: number; y: number } | null>(null);
  const [assemblyDimensions, setAssemblyDimensions] = useState<{ x: number; y: number; z: number } | null>(null);
  const [assemblyBounds, setAssemblyBounds] = useState<{ min: [number, number, number]; max: [number, number, number] }>({
    min: [-55, -35, -20],
    max: [55, 35, 20],
  });

  const [metrics, setMetrics] = useState<McadMeshMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [ecadSummary, setEcadSummary] = useState<ActiveEcadPcbSummary | null>(null);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const [exportingFormat, setExportingFormat] = useState<McadExportFormat | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ text: string; isError?: boolean } | null>(null);

  const cubeSyncRef = useRef<((camera: THREE.Camera) => void) | null>(null);
  const orbitDeltaHandlerRef = useRef<((dxPx: number, dyPx: number) => void) | null>(null);
  const modelStatsRef = useRef<McadModelStats | null>(null);
  const browserFileInputRef = useRef<HTMLInputElement | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const metricsGenRef = useRef(0);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenPartIdsRef = useRef(hiddenPartIds);
  hiddenPartIdsRef.current = hiddenPartIds;
  const selectedPartRef = useRef(selectedPart);
  selectedPartRef.current = selectedPart;
  const spotlightActiveRef = useRef(spotlightActive);
  spotlightActiveRef.current = spotlightActive;

  useEffect(() => {
    setEcadSummary(getActiveEcadPcbSummary());
    try {
      const stored = localStorage.getItem(RECENT_FILES_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setRecentFiles(parsed);
          return;
        }
      }
      setRecentFiles([]);
    } catch {
      setRecentFiles([]);
    }
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      if (activeBlobUrlRef.current) {
        URL.revokeObjectURL(activeBlobUrlRef.current);
        activeBlobUrlRef.current = null;
      }
    };
  }, []);

  const addRecentFile = useCallback((filePath: string) => {
    if (!filePath || filePath.startsWith('blob:')) return;
    setRecentFiles((prev) => {
      const updated = [filePath, ...prev.filter((p) => p !== filePath)].slice(0, 6);
      try { localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(updated)); } catch {}
      return updated;
    });
  }, []);

  const showNotice = useCallback((text: string, isError = false) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setStatusNotice({ text, isError });
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setStatusNotice((cur) => (cur?.text === text ? null : cur));
    }, 3600);
  }, []);

  const refreshMetrics = useCallback(async (targetPartId?: string | null) => {
    const stats = modelStatsRef.current;
    if (!stats) return;
    const gen = ++metricsGenRef.current;
    setMetricsLoading(true);
    try {
      const result = await analyzeMcadMetrics(stats, targetPartId);
      if (gen === metricsGenRef.current) {
        setMetrics(result);
      }
    } catch {
      if (gen === metricsGenRef.current) {
        setMetrics(null);
      }
    } finally {
      if (gen === metricsGenRef.current) {
        setMetricsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (partsOpen && selectedPart?.id) {
      void refreshMetrics(selectedPart.id);
    } else {
      setMetrics(null);
    }
  }, [partsOpen, selectedPart?.id, refreshMetrics]);

  useEffect(() => {
    const onModelUpdated = (e: any) => {
      const path = e?.detail?.modelPath;
      if (path) {
        setModelUrl(path);
        setSelectedPart(null);
        setHiddenPartIds(new Set());
        addRecentFile(path);
      }
    };
    const onCrossSectionSync = (e: any) => {
      const axis = e?.detail?.axis;
      const offsetMm = Number(e?.detail?.offsetMm ?? 0);
      if (axis === 'x' || axis === 'y' || axis === 'z') {
        setClippingAxis(axis);
        if (Number.isFinite(offsetMm)) setClippingOffset(offsetMm);
      }
    };
    const onDrcUpdated = (e: any) => {
      const report = e?.detail?.drc as McadDrcReport | undefined;
      if (report && typeof report === 'object') {
        setDrcReport(report);
      }
    };
    const onProjectUpdated = (e: any) => {
      const summary = e?.detail?.summary;
      const projectDir = e?.detail?.projectDir;
      if (summary && typeof summary === 'object') {
        useMcadStore.getState().setActiveProjectFromEvent(summary);
      } else if (projectDir && typeof projectDir === 'string') {
        void useMcadStore.getState().openProject(projectDir);
      }
    };
    window.addEventListener('arc-mcad-model-updated', onModelUpdated);
    window.addEventListener('arc-mcad-cross-section', onCrossSectionSync);
    window.addEventListener('arc-mcad-drc-updated', onDrcUpdated);
    window.addEventListener('arc-mcad-project-updated', onProjectUpdated);

    let probeCancelled = false;
    // Probe lightweight local MCAD engine readiness when running in Tauri desktop
    if ((window as any).__TAURI_INTERNALS__?.invoke) {
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke<{ ready?: boolean; status_message?: string }>('mcad_get_runtime_status'))
        .then((st) => {
          if (!probeCancelled && st && typeof st.ready === 'boolean') {
            setRuntimeReady(st.ready);
            setRuntimeStatusLabel(st.status_message || '');
          }
        })
        .catch(() => {});
    }

    return () => {
      probeCancelled = true;
      window.removeEventListener('arc-mcad-model-updated', onModelUpdated);
      window.removeEventListener('arc-mcad-cross-section', onCrossSectionSync);
      window.removeEventListener('arc-mcad-drc-updated', onDrcUpdated);
      window.removeEventListener('arc-mcad-project-updated', onProjectUpdated);
    };
  }, [addRecentFile]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const fileName = modelUrl ? modelUrl.split(/[\\/]/).pop() : null;
      (window as any).__arcMcadState__ = {
        modelUrl,
        modelName: fileName,
        preset: activePreset,
        displayMode,
        projectionMode,
        navMode,
        clippingAxis,
        clippingOffset,
        explodedPercent,
        measureActive,
        selectedPartName: selectedPart?.name || null,
      };
    }
  }, [modelUrl, activePreset, displayMode, projectionMode, navMode, clippingAxis, clippingOffset, explodedPercent, measureActive, selectedPart]);

  const handleCameraPreset = useCallback((preset: CameraPreset, direction?: [number, number, number]) => {
    setActivePreset(preset);
    setCameraTrigger({ preset, direction, nonce: Date.now() });
  }, []);

  const handleOpenFile = useCallback(async () => {
    try {
      if (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({
          multiple: false,
          filters: [{ name: 'CAD Files', extensions: ['step', 'stp', 'stl', 'obj', 'glb', 'gltf'] }],
        });
        if (selected && typeof selected === 'string') {
          setModelUrl(selected);
          setSelectedPart(null);
          setHiddenPartIds(new Set());
          addRecentFile(selected);
        }
        return;
      }
      browserFileInputRef.current?.click();
    } catch (err: any) {
      showNotice(err?.message || 'Unable to open CAD file picker', true);
    }
  }, [addRecentFile, showNotice]);

  const handleImportEcadPcb = useCallback(async () => {
    try {
      showNotice('Loading active KiCad 3D PCB...');
      const { glbPath, summary } = await importActiveKicadPcbToMcad();
      setEcadSummary(summary);
      setModelUrl(glbPath);
      setSelectedPart(null);
      setHiddenPartIds(new Set());
      addRecentFile(glbPath);
      showNotice(`Loaded KiCad PCB (${summary.projectName || 'Board'})`);
    } catch (err: any) {
      showNotice(err?.message || 'Failed importing KiCad PCB', true);
    }
  }, [addRecentFile, showNotice]);

  const handleDesignEnclosure = useCallback(async () => {
    const summary = getActiveEcadPcbSummary();
    setEcadSummary(summary);
    let stepPath: string | null = null;
    if (summary.hasPcb && typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      try {
        showNotice('Exporting KiCad PCB STEP for Arc...');
        stepPath = await exportActivePcbStepForAgent();
      } catch {}
    }
    const plan = buildEnclosureOrchestrationPlan('Design a modular production enclosure for the active KiCad PCB', {
      pcbPath: summary.pcbPath,
      pcbStepPath: stepPath,
      pcbGlbPath: summary.glbPath,
      boardWidthMm: summary.boardWidthMm ?? undefined,
      boardHeightMm: summary.boardHeightMm ?? undefined,
      mountingHoleCount: 4,
      connectorCount: summary.tallOrEdgeRefs.length,
    });
    mentionEnclosureDesignToArc({
      stats: modelStatsRef.current,
      ecadSummary: summary,
      stepPath,
      modelUrl,
      wallThicknessMm: plan.wallThicknessMm,
      pcbClearanceMm: plan.pcbClearanceMm,
    });
  }, [modelUrl, showNotice]);

  const handleReloadModel = useCallback(() => {
    if (!modelUrl) {
      showNotice('Reloaded starter example');
      return;
    }
    showNotice('Reloading 3D model...');
    const current = modelUrl;
    setSelectedPart(null);
    setHiddenPartIds(new Set());
    setModelUrl(null);
    setTimeout(() => {
      setModelUrl(current);
      showNotice('Model reloaded');
    }, 50);
  }, [modelUrl, showNotice]);

  const handleBrowserFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (/\.(step|stp)$/i.test(file.name)) {
      showNotice('Open STEP files from desktop workspace or via mcad_build', true);
      e.target.value = '';
      return;
    }
    if (activeBlobUrlRef.current) URL.revokeObjectURL(activeBlobUrlRef.current);
    const blobUrl = URL.createObjectURL(file);
    activeBlobUrlRef.current = blobUrl;
    setModelUrl(blobUrl);
    setSelectedPart(null);
    setHiddenPartIds(new Set());
    e.target.value = '';
  }, [showNotice]);

  const handleExport = useCallback(async (format: McadExportFormat) => {
    setExportingFormat(format);
    try {
      let targetOut: string | undefined;
      if (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)) {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const picked = await save({
          filters: [{ name: `${format.toUpperCase()} CAD`, extensions: [format] }],
          defaultPath: `enclosure_export.${format}`,
        });
        if (!picked) return;
        targetOut = picked;
      }
      const out = await executeMcadExport({ format, stats: modelStatsRef.current, modelUrl, targetPath: targetOut });
      showNotice(out.ok ? `Exported ${format.toUpperCase()} (${out.fileName})` : (out.error || 'Export failed'), !out.ok);
    } catch (err: any) {
      showNotice(err?.message || 'Export failed', true);
    } finally {
      setExportingFormat(null);
    }
  }, [modelUrl, showNotice]);

  const clippingRange = useMemo(() => {
    const idx = clippingAxis === 'x' ? 0 : clippingAxis === 'y' ? 1 : 2;
    const min = Math.floor(assemblyBounds.min[idx]! - 2);
    const max = Math.ceil(assemblyBounds.max[idx]! + 2);
    return min < max ? { min, max } : { min: -50, max: 50 };
  }, [clippingAxis, assemblyBounds]);

  const handleChangeClippingAxis = useCallback((axis: ClippingPlaneAxis) => {
    setClippingAxis(axis);
    if (axis !== 'none') {
      const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
      setClippingOffset(Math.round(((assemblyBounds.min[idx]! + assemblyBounds.max[idx]!) / 2) * 10) / 10);
    }
  }, [assemblyBounds]);

  const handleTogglePartVisibility = useCallback((partId: string) => {
    const next = new Set(hiddenPartIdsRef.current);
    const willHide = !next.has(partId);
    if (willHide) next.add(partId);
    else next.delete(partId);
    hiddenPartIdsRef.current = next;
    setHiddenPartIds(next);
    if (willHide && selectedPartRef.current?.id === partId) {
      selectedPartRef.current = null;
      spotlightActiveRef.current = false;
      setSelectedPart(null);
      setSpotlightActive(false);
    }
  }, []);

  const handleShowAllParts = useCallback(() => {
    if (hiddenPartIdsRef.current.size === 0) return;
    const empty = new Set<string>();
    hiddenPartIdsRef.current = empty;
    setHiddenPartIds(empty);
  }, []);

  const handleResetView = useCallback(() => {
    const empty = new Set<string>();
    hiddenPartIdsRef.current = empty;
    selectedPartRef.current = null;
    spotlightActiveRef.current = false;
    setHiddenPartIds(empty);
    setSelectedPart(null);
    setSpotlightActive(false);
    setClippingAxis('none');
    setExplodedPercent(0);
    setDisplayMode('shaded-edges');
    setMeasureActive(false);
    setMeasureResult(null);
  }, []);

  const handleToggleSpotlight = useCallback((part?: McadPartMeta | null) => {
    if (part) {
      if (selectedPartRef.current?.id === part.id && spotlightActiveRef.current) {
        spotlightActiveRef.current = false;
        setSpotlightActive(false);
      } else {
        selectedPartRef.current = part;
        spotlightActiveRef.current = true;
        setSelectedPart(part);
        setSpotlightActive(true);
      }
    } else {
      const next = !spotlightActiveRef.current;
      spotlightActiveRef.current = next;
      setSpotlightActive(next);
      if (next && !selectedPartRef.current && parts.length > 0) {
        selectedPartRef.current = parts[0]!;
        setSelectedPart(parts[0]!);
      }
    }
  }, [parts]);

  const handleRunDrcCheck = useCallback(async () => {
    setPartsOpen(true);
    setInspectorTab('drc');
    setDrcLoading(true);
    try {
      if (modelUrl && !modelUrl.startsWith('blob:')) {
        const { mcpClientManager } = await import('../../services/mcp/mcpClientManager');
        const res = await mcpClientManager.callTool('arc-mcad', 'mcad_drc_check', {
          model_path: modelUrl,
          process: 'fdm_3d_print',
          material: 'PLA',
        }, { bypassInProcessRedirect: true });
        if (!res.isError) {
          const parsed = typeof res.content === 'string' ? JSON.parse(res.content) : res.content;
          if (parsed && typeof parsed === 'object') {
            setDrcReport(parsed as McadDrcReport);
            showNotice(parsed.passed ? `DRC passed (${parsed.score_out_of_100}/100)` : `DRC found ${parsed.error_count || 0} errors`);
            return;
          }
        }
      }
      await refreshMetrics(selectedPart?.id || null);
      showNotice('Updated local mesh volume & mass metrics');
    } catch (err: any) {
      showNotice(err?.message || 'DRC audit unavailable; refreshed local mesh metrics', true);
      await refreshMetrics(selectedPart?.id || null);
    } finally {
      setDrcLoading(false);
    }
  }, [modelUrl, refreshMetrics, selectedPart, showNotice]);

  const handleSendDrcFixesToAgent = useCallback(() => {
    if (typeof window === 'undefined' || !drcReport) return;
    const issues = [...(drcReport.errors || []), ...(drcReport.warnings || [])];
    const lines = issues.map((i, idx) => `${idx + 1}. [${i.rule}] ${i.message}${i.fix_recipe ? ` -> ${i.fix_recipe}` : ''}`);
    const prompt = [
      `Fix the following 3D Product DRC findings (current score ${drcReport.score_out_of_100}/100) and re-verify with mcad_build_and_verify + mcad_capture_views:`,
      ...lines,
    ].join('\n');
    window.dispatchEvent(new CustomEvent('arc-open-chat'));
    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'mcad-drc',
          label: '3D DRC Fixes',
          source: 'mcad',
          icon: 'verified',
          color: '#F43F5E',
          value: prompt,
        },
      })
    );
  }, [drcReport]);

  const handleSnapViewToAgent = useCallback(() => {
    if (typeof window === 'undefined') return;
    const dimsStr = assemblyDimensions
      ? `${assemblyDimensions.x} × ${assemblyDimensions.y} × ${assemblyDimensions.z} mm`
      : 'unknown';
    const label = useMcadStore.getState().activeProject?.name || (modelUrl ? modelUrl.split(/[\\/]/).pop() || '3D Model' : '3D Assembly');
    const context = [
      `Inspect current Product 3D model "${label}" (${dimsStr}, view mode: ${displayMode}${clippingAxis !== 'none' ? `, section: ${clippingAxis.toUpperCase()}@${clippingOffset}mm` : ''}).`,
      modelUrl && !modelUrl.startsWith('blob:') ? `Model path: ${modelUrl}` : '',
      'Use mcad_capture_views (iso_front, xray, translucent, section_xz) and mcad_drc_check to audit geometry, cutouts, and fit.',
    ].filter(Boolean).join('\n');
    window.dispatchEvent(new CustomEvent('arc-open-chat'));
    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'mcad-view',
          label: `3D View: ${label}`,
          source: 'mcad',
          icon: 'view_in_ar',
          color: '#38BDF8',
          value: context,
        },
      })
    );
    showNotice('Sent 3D view context to Agent Chat');
  }, [assemblyDimensions, clippingAxis, clippingOffset, displayMode, modelUrl, showNotice]);

  const handleInstallRuntime = useCallback(async () => {
    if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__?.invoke) return;
    setCadTagDismissed(false);
    try { localStorage.removeItem('arc_mcad_ready_tag_dismissed_v1'); } catch {}
    setRuntimeInstalling(true);
    setRuntimeStatusLabel('Downloading CAD kernel (~140 MB)...');
    const startDownload = useDownloadManagerStore.getState().startDownload;
    try {
      const status = await startDownload(
        {
          id: 'mcad',
          title: '3D CAD Engine',
          subtitle: 'build123d + OpenCASCADE · ~140 MB',
          icon: 'view_in_ar',
          initialStage: 'Downloading CAD kernel (~140 MB)...',
          hideFromGlobalHeader: true,
        },
        async ({ updateProgress }) => {
          let unlisten: (() => void) | null = null;
          try {
            const { listen } = await import('@tauri-apps/api/event');
            unlisten = await listen<{ percent?: number; message?: string }>('mcad-runtime-progress', (ev) => {
              const pct = ev.payload?.percent != null ? ev.payload.percent : null;
              const msg = ev.payload?.message || (pct != null ? `Installing ${pct}%` : 'Installing CAD...');
              setRuntimeStatusLabel(pct != null ? `Installing ${pct}%` : msg);
              updateProgress({ percent: pct, stage: msg });
            });
            const { invoke } = await import('@tauri-apps/api/core');
            return await invoke<{ ready?: boolean; status_message?: string }>('mcad_install_runtime');
          } finally {
            if (unlisten) { try { unlisten(); } catch {} }
          }
        },
        () => void handleInstallRuntime()
      );
      setRuntimeReady(Boolean(status?.ready));
      setRuntimeStatusLabel(status?.status_message || 'CAD engine ready');
      showNotice(status?.status_message || '3D CAD engine installed and ready');
    } catch (err: any) {
      showNotice(err?.message || 'Failed installing 3D CAD engine', true);
      setRuntimeStatusLabel('Retry Install (~140MB)');
    } finally {
      setRuntimeInstalling(false);
    }
  }, [showNotice]);

  const handleKeyDownEvent = useCallback((e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target?.isContentEditable
    ) {
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === 'f') handleCameraPreset('iso');
    else if (k === 'h' && (e.shiftKey || e.altKey)) {
      if (hiddenPartIds.size > 0) {
        e.preventDefault();
        handleShowAllParts();
      }
    } else if (k === 'h' && !e.altKey) {
      if (selectedPart) {
        e.preventDefault();
        handleTogglePartVisibility(selectedPart.id);
      }
    } else if (k === 'm') { setMeasureActive((v) => !v); setMeasureResult(null); }
    else if (k === 'p') setProjectionMode((m) => (m === 'perspective' ? 'orthographic' : 'perspective'));
    else if (k === 'i') setPartsOpen((v) => !v);
    else if (k === 't') setDisplayMode((m) => (m === 'translucent' ? 'shaded-edges' : 'translucent'));
    else if (k === 'x') setDisplayMode((m) => (m === 'xray' ? 'shaded-edges' : 'xray'));
    else if (k === 'c') handleChangeClippingAxis(clippingAxis === 'none' ? 'z' : 'none');
    else if (k === 'd') void handleRunDrcCheck();
    else if (e.key === 'Escape') {
      if (measureActive) { setMeasureActive(false); setMeasureResult(null); }
      else if (spotlightActive) { setSpotlightActive(false); }
      else if (selectedPart) { setSelectedPart(null); }
      else if (clippingAxis !== 'none') { setClippingAxis('none'); }
      else if (explodedPercent > 0) { setExplodedPercent(0); }
      else if (displayMode !== 'shaded-edges') { setDisplayMode('shaded-edges'); }
    }
  }, [
    clippingAxis,
    displayMode,
    explodedPercent,
    handleCameraPreset,
    handleChangeClippingAxis,
    handleRunDrcCheck,
    handleShowAllParts,
    handleTogglePartVisibility,
    hiddenPartIds.size,
    measureActive,
    selectedPart,
    spotlightActive,
  ]);

  useEffect(() => {
    if (!isActive) return;
    window.addEventListener('keydown', handleKeyDownEvent);
    return () => window.removeEventListener('keydown', handleKeyDownEvent);
  }, [isActive, handleKeyDownEvent]);

  const handleKeyDown = useCallback((_e: React.KeyboardEvent<HTMLDivElement>) => {
    // Handled reliably via window keydown listener while Product 3D is active
  }, []);

  const hasActiveViewOverrides =
    hiddenPartIds.size > 0 ||
    clippingAxis !== 'none' ||
    explodedPercent > 0 ||
    displayMode !== 'shaded-edges' ||
    spotlightActive;

  return {
    modelUrl, setModelUrl, explodedPercent, setExplodedPercent,
    explodeGuidesEnabled, setExplodeGuidesEnabled, displayMode, setDisplayMode,
    projectionMode, setProjectionMode, navMode, setNavMode, turntableActive, setTurntableActive,
    showStage, setShowStage, clippingAxis, clippingOffset, setClippingOffset,
    clippingInverted, setClippingInverted, clippingRange, handleChangeClippingAxis,
    measureActive, setMeasureActive, measureClearNonce, setMeasureClearNonce,
    measureResult, setMeasureResult, cameraTrigger, focusPartTrigger, setFocusPartTrigger,
    partsOpen, setPartsOpen, parts, setParts, hiddenPartIds, setHiddenPartIds,
    selectedPart, setSelectedPart, spotlightActive, setSpotlightActive,
    hoveredPartInfo, setHoveredPartInfo, assemblyDimensions, setAssemblyDimensions,
    setAssemblyBounds, metrics, metricsLoading, ecadSummary, setEcadSummary,
    recentFiles, clearRecentFiles: () => {
      setRecentFiles([]);
      try { localStorage.removeItem(RECENT_FILES_KEY); } catch {}
    },
    exportingFormat, statusNotice, cubeSyncRef, orbitDeltaHandlerRef, modelStatsRef,
    browserFileInputRef, refreshMetrics, handleCameraPreset, handleOpenFile, handleReloadModel,
    handleImportEcadPcb, handleDesignEnclosure, handleBrowserFileChange, handleExport,
    inspectorTab, setInspectorTab, drcReport, drcLoading,
    runtimeReady, runtimeInstalling, runtimeStatusLabel, cadTagDismissed, handleDismissCadTag,
    handleRunDrcCheck, handleSendDrcFixesToAgent, handleSnapViewToAgent, handleInstallRuntime,
    handleTogglePartVisibility, handleShowAllParts, handleResetView, hasActiveViewOverrides,
    handleToggleSpotlight, handleKeyDown,
  };
}
