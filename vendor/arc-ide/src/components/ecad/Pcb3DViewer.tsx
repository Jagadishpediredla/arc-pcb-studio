import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { LayoutGroup, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { useEcadStore } from '../../stores/ecadStore';
import { GlidingDock, GlidingDockButton } from '../Common/GlidingDock';
import { InlineTooltip } from '../Common/InlineTooltip';
import { NO_BOUNCE_TRANSITION } from '../Common/SotaMotion';
import { WorkspaceBottomDock } from '../Common/WorkspaceBottomDock';
import { EcadLoadingOverlay } from './EcadLoadingOverlay';
import { PcbEmptyStateCard } from './PcbEmptyStateCard';
import { applyAutoLayoutSnapshotToReal3dScene } from './pcb3dLiveAutoLayoutOverlay';
import { Pcb3dLivePlacementAnimator } from './pcb3dLivePlacementAnimator';
import { Pcb3dLiveTraceAnimator } from './pcb3dLiveTraceAnimator';
import { batchStaticPcbMeshes, disposeObject3D } from './pcb3dMeshBatcher';
import { syncDynamicPcbClipPlanes } from './pcb3dCopperEnhancer';
import { useEcadChoreographyStore } from '../../stores/ecad/ecadChoreographyStore';
import {
    Pcb3dChoreographySession,
    type DynamicPartGroupEntry,
    type PcbBoardToWorldTransform,
} from './pcb3dChoreography';
import {
    acquireParkedPcb3dStage,
    getPcb3dCameraState,
    invalidateParkedPcb3dStage,
    loadPcb3dGlbBinary,
    parkPcb3dStage,
    savePcb3dCameraState,
} from './pcb3dAssetCache';
import { pickPcb3dComponentAtNdc, resolvePcb3dComponentLabel } from './pcb3dPicking';
import {
    buildPcb3dNetCopperHighlightGroup,
    buildPcb3dNetCopperIndex,
    pickPcb3dNetTraceAtNdc,
    resolveConnectedRefsForNet,
    type Pcb3dNetCopperIndex,
} from './pcb3dNetCopperTrace';
import { Pcb3dPlacementToolbar } from './Pcb3dPlacementToolbar';
import {
    createPcb3dSelectedNameMarker,
    syncPcb3dSelectedNameMarkerVisibility,
    type Pcb3dSelectedNameMarker,
} from './Pcb3dFloatingComponentBar';
import { Pcb3dPowerThermalOverlay } from './pcb3dPowerThermalOverlay';
import { usePcb3dPlacementController } from './usePcb3dPlacementController';
import {
    createPcb3dBoardGridOverlay,
    PCB3D_BOARD_GRID_NAME,
    syncPcb3dBoardGridOverlay,
    type Pcb3dBoardGridOverlay,
} from './pcb3dBoardGrid';
import {
    redoEcadGitDomain,
    undoEcadGitDomain,
    useEcadGitVcs,
} from '../../services/ecad/ecadGitVcsService';
import { cancelPendingInteractivePcbTimers } from '../../stores/ecad/ecadPcb3dPlacementActions';
import { roundMm, snapToGridMm, type Pcb3dFootprintMove } from './pcb3dPlacementEngine';
import {
    clearLiveDragFootprintProxies,
    syncLiveDragFootprintProxies,
} from './pcb3dPlacementOverlays';
import { setInteractivePcbDragActive } from '../../stores/ecad/ecadPcb3dPlacementActions';
import type { Pcb2dLayerStack3DHandle } from './Pcb2dLayerStack3D';
import { usePcb2dCompareLayers } from './usePcb2dCompareLayers';
import {
    Pcb2dComparePane,
    type ComparePaneSyncHooks,
} from './Pcb2dComparePane';
import {
    drawCompareCrosshairOverlay,
    screenToBoard,
    type CompareCrosshairPoint,
    type CompareViewport,
} from './pcb2dCompareCanvas';
import {
    applySharedViewportTo3dTopCamera,
    computeSvgToWorldTransform,
    fitSharedViewportToBoard,
    syncSharedViewportFrom3dTopCamera,
} from './pcb3dCompareSync';
import {
    applyPcb3dStudioLighting,
    fitPcb3dStudioShadows,
    Pcb3dStudioLightingRig,
} from './pcb3dStudioLighting';
import { mentionCircuitComponentToArc } from './ecadMentionHelper';
import { formatNetDisplayName } from './ecadNetUtils';
import {
    computeCameraPoseFromCommand,
    directionToAngles,
    EcadCameraCommand,
    EcadCameraTelemetry,
    registerEcadViewerController,
    roundTuple3,
} from './ecadCameraBridge';
import {
    applyCad3dNavMode,
    applyCadCursorAnchoredZoom,
    attachCad3dNavigation,
    Cad3dNavMode,
    createCad3dDampingTracker,
} from '../../utils/cad3dNavigation';
import { createCad3dFramePacer, detectIntegratedWebglGpu } from '../../utils/cad3dFramePacer';

export interface Pcb3DViewerProps {
    fitSignal?: number;
    isActive?: boolean;
    forceBareBoard?: boolean;
    hideDocks?: boolean;
}

function isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

const isSoftwareGl = (() => {
    if (typeof document === 'undefined') return false;
    try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    } catch {
        return false;
    }
})();

interface CameraTransitionState {
    active: boolean;
    startTime: number;
    durationMs: number;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startRadius: number;
    endRadius: number;
    startPhi: number;
    endPhi: number;
    startTheta: number;
    deltaTheta: number;
}

export const Pcb3DViewer = forwardRef<Pcb2dLayerStack3DHandle, Pcb3DViewerProps>(
    ({ fitSignal, isActive = true, forceBareBoard = false, hideDocks = false }, ref) => {
    const {
        pcb3dGlbPath,
        pcb3dRevision,
        pcb3dXray,
        pcb3dShowParts,
        pcb3dShowCopper,
        pcb3dDimOthers,
        setPcb3dXray,
        setPcb3dShowParts,
        setPcb3dShowCopper,
        setPcb3dDimOthers,
        pcbPlacementSideMode,
        pcbPlacementDensityMode,
        pcbCopperLayersMode,
        setPcbPlacementSideMode,
        setPcbPlacementDensityMode,
        setPcbCopperLayersMode,
        lastAutoLayoutTimings,
        dismissLayerCongestionWarning,
        updateViewportMeta,
        selectedRef,
        selectedNet,
        selectRef,
        selectNet,
        setActiveTab,
        project,
        netlist,
        isRendering,
        autoLayoutProgress,
        liveBuildSnapshot,
        lastError,
        isSnipLocked,
        pcbPlacementDirty,
        isRoutingDeferredPcb,
        pcbCopperDrcReport,
        isCheckingCopperDrc,
        fixPcb3dCopperShorts,
        commitPcb3dFootprintMoves,
        autoArrangePcb3d,
        runDeferredPcbRouting,
        autoLayoutAndRoutePcb,
        isInspectorOpen,
        inspectorTab,
        setInspectorTab,
        setInspectorOpen,
        refreshActiveProject,
        renderPcb3d,
        pcbSimMode,
        pcbSimResult,
        pcbSimLoading,
        pcbSimRailNet,
        pcbSimSignalFilter,
        pcbSimSignalNet,
        runPcbPowerThermalSim,
        resetPcbSimState,
    } = useEcadStore(
        useShallow((state) => ({
        pcb3dGlbPath: state.pcb3dGlbPath,
        pcb3dRevision: state.pcb3dRevision,
        pcb3dXray: state.pcb3dXray,
        pcb3dShowParts: state.pcb3dShowParts,
        pcb3dShowCopper: state.pcb3dShowCopper,
        pcb3dDimOthers: state.pcb3dDimOthers,
        setPcb3dXray: state.setPcb3dXray,
        setPcb3dShowParts: state.setPcb3dShowParts,
        setPcb3dShowCopper: state.setPcb3dShowCopper,
        setPcb3dDimOthers: state.setPcb3dDimOthers,
        pcbPlacementSideMode: state.pcbPlacementSideMode,
        pcbPlacementDensityMode: state.pcbPlacementDensityMode,
        pcbCopperLayersMode: state.pcbCopperLayersMode,
        setPcbPlacementSideMode: state.setPcbPlacementSideMode,
        setPcbPlacementDensityMode: state.setPcbPlacementDensityMode,
        setPcbCopperLayersMode: state.setPcbCopperLayersMode,
        lastAutoLayoutTimings: state.lastAutoLayoutTimings,
        dismissLayerCongestionWarning: state.dismissLayerCongestionWarning,
        updateViewportMeta: state.updateViewportMeta,
        selectedRef: state.selectedRef,
        selectedNet: state.selectedNet,
        selectRef: state.selectRef,
        selectNet: state.selectNet,
        setActiveTab: state.setActiveTab,
        project: state.project,
        netlist: state.netlist,
        isRendering: state.isRendering,
        autoLayoutProgress: state.autoLayoutProgress,
        liveBuildSnapshot: state.liveBuildSnapshot,
        lastError: state.lastError,
        isSnipLocked: state.isSnipLocked,
        pcbPlacementDirty: state.pcbPlacementDirty,
        isRoutingDeferredPcb: state.isRoutingDeferredPcb,
        pcbCopperDrcReport: state.pcbCopperDrcReport,
        isCheckingCopperDrc: state.isCheckingCopperDrc,
        fixPcb3dCopperShorts: state.fixPcb3dCopperShorts,
        commitPcb3dFootprintMoves: state.commitPcb3dFootprintMoves,
        autoArrangePcb3d: state.autoArrangePcb3d,
        runDeferredPcbRouting: state.runDeferredPcbRouting,
        autoLayoutAndRoutePcb: state.autoLayoutAndRoutePcb,
        isInspectorOpen: state.isInspectorOpen,
        inspectorTab: state.inspectorTab,
        setInspectorTab: state.setInspectorTab,
        setInspectorOpen: state.setInspectorOpen,
        refreshActiveProject: state.refreshActiveProject,
        renderPcb3d: state.renderPcb3d,
        pcbSimMode: state.pcbSimMode,
        pcbSimResult: state.pcbSimResult,
        pcbSimLoading: state.pcbSimLoading,
        pcbSimRailNet: state.pcbSimRailNet,
        pcbSimSignalFilter: state.pcbSimSignalFilter,
        pcbSimSignalNet: state.pcbSimSignalNet,
        runPcbPowerThermalSim: state.runPcbPowerThermalSim,
        resetPcbSimState: state.resetPcbSimState,
        }))
    );

    const mountRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const lightingRigRef = useRef<Pcb3dStudioLightingRig | null>(null);
    const gridRef = useRef<THREE.GridHelper | null>(null);
    const boardGridRef = useRef<Pcb3dBoardGridOverlay | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const batchedRootRef = useRef<THREE.Group | null>(null);
    const boundsRef = useRef<{ center: THREE.Vector3; radius: number; substrateMidY: number } | null>(null);
    const componentBoxesRef = useRef<Map<string, THREE.Box3>>(new Map());
    const componentHighlightGeosRef = useRef<Map<string, THREE.BufferGeometry>>(new Map());
    const componentSidesRef = useRef<Map<string, 'top' | 'bottom'>>(new Map());
    const substrateBoxRef = useRef<THREE.Box3 | null>(null);
    const highlightGroupRef = useRef<THREE.Group | null>(null);
    const hoverHighlightGroupRef = useRef<THREE.Group | null>(null);
    const transitionRef = useRef<CameraTransitionState | null>(null);
    const requestRenderRef = useRef<((interactive?: boolean) => void) | null>(null);
    const clearHoverStateRef = useRef<(() => void) | null>(null);
    const skipNextCameraFocusRef = useRef<boolean>(false);
    const choreoSessionRef = useRef<Pcb3dChoreographySession | null>(null);
    const boardToWorldRef = useRef<PcbBoardToWorldTransform | null>(null);
    const compassNeedleRef = useRef<HTMLDivElement | null>(null);
    const selectedNameMarkerRef = useRef<Pcb3dSelectedNameMarker | null>(null);
    const compassTmpRef = useRef({
        north: new THREE.Vector3(),
        right: new THREE.Vector3(),
        up: new THREE.Vector3(),
    });
    const dynamicPartGroupsRef = useRef<Map<string, DynamicPartGroupEntry>>(new Map());
    const pcbPlacement = useEcadChoreographyStore((s) => s.pcbPlacement);
    const pcbRouting = useEcadChoreographyStore((s) => s.pcbRouting);
    const dprConfigRef = useRef<{ interactiveDpr: number; settledDpr: number }>({
        interactiveDpr: isSoftwareGl ? 0.75 : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 1.15),
        settledDpr: isSoftwareGl ? 1.0 : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 1.75),
    });
    const lastLoadedPathRef = useRef<string | null>(null);
    const loadedGlbKeyRef = useRef<string | null>(null);
    const expectedGlbKeyRef = useRef<string | null>(null);
    expectedGlbKeyRef.current = pcb3dGlbPath ? `${pcb3dGlbPath}::${pcb3dRevision || '0'}::s2` : null;
    const isActiveRef = useRef<boolean>(isActive);
    isActiveRef.current = isActive;
    const isSnipLockedRef = useRef<boolean>(isSnipLocked);
    isSnipLockedRef.current = isSnipLocked;
    const pcb3dXrayRef = useRef<boolean>(pcb3dXray);
    pcb3dXrayRef.current = pcb3dXray;
    const isAutoPlacementStage = Boolean(
        autoLayoutProgress && autoLayoutProgress.stage >= 1 && autoLayoutProgress.stage <= 3
    );
    const isAutoRoutingStage = Boolean(
        autoLayoutProgress && (autoLayoutProgress.stage === 4 || autoLayoutProgress.stage === 5)
    );
    const autoHiddenPartsForRoutingRef = useRef<boolean>(false);
    useEffect(() => {
        if (isAutoPlacementStage) {
            if (!pcb3dShowParts) {
                setPcb3dShowParts(true);
            }
            return;
        }
        if (isAutoRoutingStage) {
            if (pcb3dShowParts) {
                autoHiddenPartsForRoutingRef.current = true;
                setPcb3dShowParts(false);
            }
            return;
        }
        if (autoHiddenPartsForRoutingRef.current) {
            autoHiddenPartsForRoutingRef.current = false;
            setPcb3dShowParts(true);
        }
    }, [isAutoPlacementStage, isAutoRoutingStage, pcb3dShowParts, setPcb3dShowParts]);

    const isEffectiveShowParts = forceBareBoard ? false : pcb3dShowParts;
    const pcb3dShowPartsRef = useRef<boolean>(isEffectiveShowParts);
    pcb3dShowPartsRef.current = isEffectiveShowParts;
    const selectedRefRef = useRef<string | null>(selectedRef);
    selectedRefRef.current = selectedRef;
    const selectedNetRef = useRef<string | null>(selectedNet);
    selectedNetRef.current = selectedNet;
    const netlistRef = useRef(netlist);
    netlistRef.current = netlist;
    const projectRef = useRef(project);
    projectRef.current = project;
    const selectRefRef = useRef(selectRef);
    selectRefRef.current = selectRef;
    const selectNetRef = useRef(selectNet);
    selectNetRef.current = selectNet;
    const pcbCopperIndexRef = useRef<Pcb3dNetCopperIndex | null>(null);
    const pcbBakedCopperIndexRef = useRef<Pcb3dNetCopperIndex | null>(null);
    const [copperIndexVersion, setCopperIndexVersion] = useState(0);
    const powerThermalOverlayRef = useRef<Pcb3dPowerThermalOverlay | null>(null);
    const simOpen = Boolean(isInspectorOpen && inspectorTab === 'sim');
    const visibleRefsForSelectedNetRef = useRef<ReadonlySet<string> | null>(null);

    const [loadError, setLoadError] = useState<string | null>(null);
    const [isLoadingModel, setIsLoadingModel] = useState<boolean>(false);
    const isLoadingModelRef = useRef<boolean>(false);
    isLoadingModelRef.current = isLoadingModel;
    const [modelReadyToken, setModelReadyToken] = useState(0);

    useEffect(() => {
        const overlay = powerThermalOverlayRef.current;
        if (!overlay) return;
        overlay.update({
            result: pcbSimResult,
            mode: pcbSimMode,
            selectedRailNet: pcbSimRailNet,
            signalFilter: pcbSimSignalFilter,
            selectedSignalNet: pcbSimSignalNet,
            selectedNet,
            copperIndex: pcbCopperIndexRef.current,
            stackupLayers: (project?.pcb_layers || []).map((l) => l.canonical_name),
            footprints: project?.pcb_footprints,
            boardToWorld: boardToWorldRef.current,
            enabled: simOpen,
        });
        requestRenderRef.current?.(overlay.isAnimating());
    }, [
        simOpen,
        pcbSimMode,
        pcbSimResult,
        pcbSimRailNet,
        pcbSimSignalFilter,
        pcbSimSignalNet,
        selectedNet,
        copperIndexVersion,
        project?.pcb_layers,
        project?.pcb_footprints,
        modelReadyToken,
    ]);

    useEffect(() => {
        resetPcbSimState();
    }, [project?.pcb_path, resetPcbSimState]);
    const [activePreset, setActivePreset] = useState<'iso' | 'top' | 'bottom' | null>('iso');
    const activePresetRef = useRef<'iso' | 'top' | 'bottom' | null>('iso');
    activePresetRef.current = activePreset;
    const [isoAssistPulseKey, setIsoAssistPulseKey] = useState(0);
    const [navModeAssistPulseKey, setNavModeAssistPulseKey] = useState(0);
    const lastIsoAssistMsRef = useRef(0);
    const lastNavAssistMsRef = useRef(0);
    const triggerIsoAssistBlink = useCallback((force = false) => {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!force && now - lastIsoAssistMsRef.current < 1600) return;
        lastIsoAssistMsRef.current = now;
        setIsoAssistPulseKey((k) => k + 1);
    }, []);
    const triggerIsoAssistBlinkRef = useRef(triggerIsoAssistBlink);
    triggerIsoAssistBlinkRef.current = triggerIsoAssistBlink;
    const triggerNavModeAssistBlink = useCallback((reason: 'locked_side' | 'pan_mode') => {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastNavAssistMsRef.current < 2200) return;
        lastNavAssistMsRef.current = now;
        setNavModeAssistPulseKey((k) => k + 1);
        if (reason === 'locked_side' || activePresetRef.current === 'top' || activePresetRef.current === 'bottom') {
            triggerIsoAssistBlink(false);
        }
    }, [triggerIsoAssistBlink]);
    const triggerNavModeAssistBlinkRef = useRef(triggerNavModeAssistBlink);
    triggerNavModeAssistBlinkRef.current = triggerNavModeAssistBlink;
    const [navMode, setNavMode] = useState<Cad3dNavMode>('rotate');
    const navModeRef = useRef<Cad3dNavMode>('rotate');
    navModeRef.current = navMode;
    const [isEditMode, setIsEditMode] = useState<boolean>(false);
    const isEditModeRef = useRef<boolean>(false);
    isEditModeRef.current = isEditMode;
    const exitEditModeRef = useRef<(() => void) | null>(null);
    const [compare3dOpen, setCompare3dOpen] = useState<boolean>(false);
    const compare3dOpenRef = useRef<boolean>(false);
    compare3dOpenRef.current = compare3dOpen;
    const [compareLayerName, setCompareLayerName] = useState<string>('F.Cu');
    const compareLayersData = usePcb2dCompareLayers(compare3dOpen);
    const compareLayersDataRef = useRef(compareLayersData);
    compareLayersDataRef.current = compareLayersData;
    const compareSharedVpRef = useRef<CompareViewport>({
        cx: 0,
        cy: 0,
        scale: 1,
        fittedScale: 1,
        initialized: false,
    });
    const compareCrosshairRef = useRef<CompareCrosshairPoint | null>(null);
    const compareRightHooksRef = useRef<ComparePaneSyncHooks | null>(null);
    const compareLeftCrosshairCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const compareLeftCrosshairRafRef = useRef<number>(0);
    const isApplyingCompareFrom2dRef = useRef<boolean>(false);
    const sync2dFrom3dCompareRef = useRef<((moving: boolean) => void) | null>(null);
    const applySharedVpTo3dRef = useRef<((moving: boolean) => void) | null>(null);
    const enterCompare3dRef = useRef<(() => void) | null>(null);
    const exitCompare3dRef = useRef<(() => void) | null>(null);
    const compareLayerNameRef = useRef<string>(compareLayerName);
    compareLayerNameRef.current = compareLayerName;
    const comparePrevStateRef = useRef<{
        navMode: Cad3dNavMode;
        preset: 'iso' | 'top' | 'bottom' | null;
        camPos: THREE.Vector3;
        target: THREE.Vector3;
    } | null>(null);
    const [hoveredComp, setHoveredComp] = useState<{
        reference: string;
        value: string;
        footprint: string;
        side: 'top' | 'bottom';
        x: number;
        y: number;
    } | null>(null);
    const [draggingComp, setDraggingComp] = useState<{
        reference: string;
        value: string;
        footprint: string;
        side: 'top' | 'bottom';
        x: number;
        y: number;
    } | null>(null);
    const draggingCompRef = useRef(draggingComp);
    draggingCompRef.current = draggingComp;
    const [hoveredNet, setHoveredNet] = useState<{
        netName: string;
        layer: string;
        kind: 'trace' | 'via';
        x: number;
        y: number;
    } | null>(null);

    // Load & parse .kicad_pcb routed copper segments, vias, and pad net bindings for 3D net highlight & trace picking
    useEffect(() => {
        const pcbPath = project?.pcb_path;
        if (autoLayoutProgress) return;
        if (!pcbPath || !isTauriRuntime()) {
            pcbCopperIndexRef.current = null;
            pcbBakedCopperIndexRef.current = null;
            setCopperIndexVersion((v) => v + 1);
            return;
        }
        let cancelled = false;
        let parseTimer: ReturnType<typeof setTimeout> | null = null;
        // Debounce slightly so Stage 8's ecad_open_project + renderPcb3d don't read & parse the .kicad_pcb twice!
        const fetchTimer = setTimeout(() => {
            if (cancelled) return;
            invoke<string>('read_file', { path: pcbPath })
                .then((pcbText) => {
                    if (cancelled) return;
                    parseTimer = setTimeout(() => {
                        if (cancelled) return;
                        const built = buildPcb3dNetCopperIndex(pcbText || '', project?.pcb_layers);
                        pcbCopperIndexRef.current = built;
                        pcbBakedCopperIndexRef.current = built;
                        setCopperIndexVersion((v) => v + 1);
                    }, 0);
                })
                .catch(() => {
                    if (!cancelled) {
                        pcbCopperIndexRef.current = null;
                        pcbBakedCopperIndexRef.current = null;
                        setCopperIndexVersion((v) => v + 1);
                    }
                });
        }, 180);
        const onCopperUpdated = (ev: Event) => {
            const detail = (ev as CustomEvent<{ pcbPath?: string; pcbText?: string }>).detail;
            if (!detail?.pcbText || (detail.pcbPath && detail.pcbPath !== pcbPath)) return;
            pcbCopperIndexRef.current = buildPcb3dNetCopperIndex(detail.pcbText, project?.pcb_layers);
            setCopperIndexVersion((v) => v + 1);
        };
        window.addEventListener("ecad-pcb-copper-updated", onCopperUpdated);
        return () => {
            cancelled = true;
            clearTimeout(fetchTimer);
            if (parseTimer !== null) clearTimeout(parseTimer);
            window.removeEventListener("ecad-pcb-copper-updated", onCopperUpdated);
        };
    }, [project?.pcb_path, project?.pcb_layers, pcb3dRevision, Boolean(autoLayoutProgress)]);

    const selectedComponentInfo = useMemo(() => {
        if (!selectedRef) return null;
        const upper = selectedRef.toUpperCase();
        const netComp = netlist?.components?.find((c) => c.reference.toUpperCase() === upper);
        const fpMeta = project?.pcb_footprints?.find((f) => f.reference.toUpperCase() === upper);
        const side =
            componentSidesRef.current.get(upper) ||
            (fpMeta?.side === 'bottom' ? 'bottom' : 'top');
        const rawFp = String(netComp?.footprint || '').trim();
        const colonIdx = rawFp.lastIndexOf(':');
        const shortFp = (colonIdx >= 0 ? rawFp.slice(colonIdx + 1) : rawFp).trim();
        return {
            reference: netComp?.reference || fpMeta?.reference || selectedRef,
            value: netComp?.value || fpMeta?.value || '',
            footprint: shortFp,
            side,
        };
    }, [selectedRef, netlist, project, modelReadyToken]);

    const clearHighlightGroup = useCallback(() => {
        if (selectedNameMarkerRef.current) {
            selectedNameMarkerRef.current.dispose();
            selectedNameMarkerRef.current = null;
        }
        const scene = sceneRef.current;
        const grp = highlightGroupRef.current;
        if (!grp) return;
        if (scene) scene.remove(grp);
        grp.traverse((obj) => {
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
                const mat = obj.material as THREE.Material;
                mat?.dispose?.();
                if (obj.userData?.ownsGeometry) {
                    obj.geometry?.dispose?.();
                }
            }
        });
        highlightGroupRef.current = null;
    }, []);

    const clearHoverHighlightGroup = useCallback(() => {
        const scene = sceneRef.current;
        const grp = hoverHighlightGroupRef.current;
        if (!grp) return;
        if (scene) scene.remove(grp);
        grp.traverse((obj) => {
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
                const mat = obj.material as THREE.Material;
                mat?.dispose?.();
                if (obj.userData?.ownsGeometry) {
                    obj.geometry?.dispose?.();
                }
            }
        });
        hoverHighlightGroupRef.current = null;
    }, []);

    /**
     * Applies X-Ray (translucent FR4 substrate/mask to reveal internal copper layers & vias),
     * Parts visibility, and Spotlight dimming when a component or net is selected.
     */
    const syncBoardVisualModesRef = useRef<() => void>(() => {});
    const syncBoardVisualModes = useCallback(() => {
        const root = batchedRootRef.current;
        if (!root) return;
        const isIsolatingNet = Boolean(selectedNet && !simOpen);
        const isSimTraceMode = Boolean(simOpen && pcbSimMode !== 'thermal');
        const selectedRefUpper = selectedRef ? selectedRef.trim().toUpperCase() : '';
        const connectedNetRefs = isIsolatingNet
            ? resolveConnectedRefsForNet(selectedNet, netlist, pcbCopperIndexRef.current)
            : null;
        visibleRefsForSelectedNetRef.current =
            isIsolatingNet && connectedNetRefs && connectedNetRefs.size > 0 ? connectedNetRefs : null;

        for (const [refKey, dyn] of dynamicPartGroupsRef.current) {
            const refUpper = refKey.trim().toUpperCase();
            const isConnectedPart =
                !isIsolatingNet || !connectedNetRefs || connectedNetRefs.size === 0 || connectedNetRefs.has(refUpper);
            // Keep part group visible even when hiding 3D bodies so per-part silkscreen labels (U3, U4, ...)
            // remain visible directly over the exposed pads while only role==='part' 3D meshes hide.
            dyn.group.visible = !isIsolatingNet || isConnectedPart || !pcb3dDimOthers;
        }

        const shouldDim = Boolean(selectedRef && !isIsolatingNet && pcb3dDimOthers);
        const choreoStateNow = useEcadChoreographyStore.getState();
        const needsDynamicParts = Boolean(
            isEditMode ||
            pcbPlacementDirty ||
            isIsolatingNet ||
            shouldDim ||
            liveBuildSnapshot ||
            autoLayoutProgress ||
            choreoStateNow.pcbPlacement ||
            choreoStateNow.pcbRouting
        );
        const staticPartsRoot = root.getObjectByName('__arc_static_parts_batch__');
        const dynamicPartsRoot = root.getObjectByName('__arc_dynamic_parts_root__');
        if (staticPartsRoot && dynamicPartsRoot && staticPartsRoot.children.length > 0) {
            staticPartsRoot.visible = !needsDynamicParts;
            dynamicPartsRoot.visible = needsDynamicParts;
        }
        const inactivePartsRoot = staticPartsRoot && dynamicPartsRoot && staticPartsRoot.children.length > 0
            ? (needsDynamicParts ? staticPartsRoot : dynamicPartsRoot)
            : null;

        const visitActive = (obj: THREE.Object3D) => {
            if (obj === inactivePartsRoot) return;
            for (let ci = 0; ci < obj.children.length; ci++) {
                visitActive(obj.children[ci]!);
            }
            if (!(obj instanceof THREE.Mesh)) return;
            const ud = obj.userData || {};
            const role: 'part' | 'substrate' | 'copper' = ud.pcbRole || 'copper';
            const isPartSilk = Boolean(ud.isPartSilk);
            const mat = obj.material as any;
            if (!mat) return;

            const partRef = (role === 'part' || isPartSilk)
                ? String(ud.refName || obj.parent?.userData?.refName || '').trim().toUpperCase()
                : '';
            const isConnectedPart =
                (role !== 'part' && !isPartSilk) ||
                !isIsolatingNet ||
                !connectedNetRefs ||
                connectedNetRefs.size === 0 ||
                (partRef ? connectedNetRefs.has(partRef) : false);
            const isSelectedPart = Boolean(selectedRefUpper && role === 'part' && partRef === selectedRefUpper);

            const hasLiveBoardReplacement = Boolean(liveBuildSnapshot?.board);
            if (role === 'part') {
                obj.visible = !isSimTraceMode && isEffectiveShowParts && (!isIsolatingNet || isConnectedPart || !pcb3dDimOthers);
            } else if (hasLiveBoardReplacement) {
                // Hide stale pre-Auto-Layout board substrate/pads/traces while the dynamically resized
                // live FR4 slab + live FastRoute copper overlay renders exact live board geometry.
                obj.visible = false;
            } else if (isPartSilk) {
                obj.visible = isSimTraceMode || !isIsolatingNet || isConnectedPart || !pcb3dDimOthers;
            } else if (role === 'substrate') {
                // Keep PCB substrate, soldermask & silkscreen visible as a translucent ghost in
                // Transparent Mesh, Net Isolation & Trace Analysis modes so traces keep clean 3D context.
                obj.visible = true;
            } else if (ud.isCopperTrace) {
                obj.visible = !isSimTraceMode && !isAutoPlacementStage && pcb3dShowCopper && (!isIsolatingNet || !pcb3dDimOthers);
            } else {
                obj.visible = !isSimTraceMode && (!isIsolatingNet || !pcb3dDimOthers);
            }

            const baseColorHex = ud.baseColorHex ?? 0xffffff;
            const baseEmissiveHex = ud.baseEmissiveHex ?? 0x000000;
            const baseEmissiveIntensity = ud.baseEmissiveIntensity ?? 1;
            const isLiveRoutingStage = Boolean(liveBuildSnapshot || autoLayoutProgress);
            const baseOpacity = ud.baseOpacity ?? 1;
            const baseTransparent = Boolean(ud.baseTransparent);
            const baseDepthWrite = Boolean(ud.baseDepthWrite);
            const baseWireframe = Boolean(ud.baseWireframe);
            const baseRenderOrder = ud.baseRenderOrder ?? obj.renderOrder ?? 0;
            if (ud.baseRenderOrder === undefined) {
                ud.baseRenderOrder = baseRenderOrder;
            }

            const dimThisMesh = shouldDim && !isSelectedPart;

            if (mat.color && typeof baseColorHex === 'number') {
                mat.color.setHex(baseColorHex);
                if (dimThisMesh) {
                    mat.color.multiplyScalar(role === 'copper' ? 0.78 : 0.68);
                }
            }

            if (mat.emissive && typeof baseEmissiveHex === 'number') {
                if (pcb3dXray && role === 'copper' && !dimThisMesh) {
                    mat.emissive.setHex(0xd97706);
                    mat.emissiveIntensity = 0.28;
                } else {
                    mat.emissive.setHex(baseEmissiveHex);
                    mat.emissiveIntensity = dimThisMesh ? baseEmissiveIntensity * 0.70 : baseEmissiveIntensity;
                }
            }

            mat.wireframe = baseWireframe;

            const prevTransparent = Boolean(mat.transparent);
            const prevWireframe = Boolean(mat.wireframe);
            if (role === 'substrate') {
                if (isSimTraceMode) {
                    if (mat.color && !ud.isSilkscreen) {
                        mat.color.setHex(0x101822);
                    }
                    mat.transparent = true;
                    mat.opacity = ud.isSilkscreen ? 0.62 : ud.isSoldermask ? 0.24 : 0.18;
                    mat.depthWrite = false;
                    obj.renderOrder = ud.isSilkscreen ? 3 : ud.isSoldermask ? 2 : 0;
                } else if (pcb3dXray || isIsolatingNet) {
                    mat.transparent = true;
                    mat.opacity = ud.isSilkscreen ? 0.36 : ud.isSoldermask ? 0.15 : 0.12;
                    mat.depthWrite = false;
                    obj.renderOrder = ud.isSilkscreen ? 3 : ud.isSoldermask ? 2 : 0;
                } else if (isLiveRoutingStage) {
                    mat.transparent = true;
                    mat.opacity = 0.30;
                    mat.depthWrite = false;
                    obj.renderOrder = baseRenderOrder;
                } else if (dimThisMesh) {
                    mat.transparent = true;
                    mat.opacity = ud.isSoldermask ? Math.min(baseOpacity, 0.70) : 0.88;
                    mat.depthWrite = ud.isSoldermask ? false : true;
                    obj.renderOrder = baseRenderOrder;
                } else {
                    mat.transparent = baseTransparent;
                    mat.opacity = baseOpacity;
                    mat.depthWrite = baseDepthWrite;
                    obj.renderOrder = baseRenderOrder;
                }
            } else if (role === 'part') {
                if (isIsolatingNet) {
                    mat.transparent = true;
                    mat.opacity = isConnectedPart ? (pcb3dXray ? 0.34 : 0.52) : 0.14;
                    mat.depthWrite = false;
                    obj.renderOrder = 4;
                } else if (isSimTraceMode) {
                    mat.transparent = true;
                    mat.opacity = 0.42;
                    mat.depthWrite = false;
                    obj.renderOrder = 4;
                } else if (pcb3dXray) {
                    mat.transparent = true;
                    mat.opacity = isSelectedPart ? 0.62 : dimThisMesh ? 0.26 : 0.38;
                    mat.depthWrite = false;
                    obj.renderOrder = 4;
                } else if (dimThisMesh) {
                    mat.transparent = true;
                    mat.opacity = 0.55;
                    mat.depthWrite = false;
                    obj.renderOrder = 4;
                } else {
                    mat.transparent = baseTransparent;
                    mat.opacity = baseOpacity;
                    mat.depthWrite = baseDepthWrite;
                    obj.renderOrder = baseRenderOrder;
                }
            } else {
                if (isIsolatingNet || isSimTraceMode) {
                    if (pcb3dXray) {
                        mat.transparent = true;
                        mat.opacity = 0.18;
                        mat.depthWrite = false;
                        obj.renderOrder = 1;
                    } else {
                        if (mat.color && typeof baseColorHex === 'number') {
                            mat.color.setHex(baseColorHex).multiplyScalar(0.32);
                        }
                        if (mat.emissive) {
                            mat.emissive.setHex(0x000000);
                            mat.emissiveIntensity = 0;
                        }
                        mat.transparent = false;
                        mat.opacity = 1.0;
                        mat.depthWrite = true;
                        obj.renderOrder = baseRenderOrder;
                    }
                } else if (dimThisMesh) {
                    mat.transparent = true;
                    mat.opacity = 0.45;
                    mat.depthWrite = false;
                    obj.renderOrder = baseRenderOrder;
                } else {
                    mat.transparent = baseTransparent;
                    mat.opacity = baseOpacity;
                    mat.depthWrite = baseDepthWrite;
                    obj.renderOrder = baseRenderOrder;
                }
            }
            // Only recompile WebGL shader program when shader-affecting flags actually flip.
            if (Boolean(mat.transparent) !== prevTransparent || Boolean(mat.wireframe) !== prevWireframe) {
                mat.needsUpdate = true;
            }
        };
        visitActive(root);
    }, [pcb3dXray, pcb3dShowParts, pcb3dShowCopper, pcb3dDimOthers, selectedRef, selectedNet, simOpen, pcbSimMode, netlist, copperIndexVersion, isEffectiveShowParts, isAutoPlacementStage, isEditMode, pcbPlacementDirty, Boolean(liveBuildSnapshot?.board), Boolean(liveBuildSnapshot || autoLayoutProgress)]);

    /**
     * Smoothly glides the camera from its current pose to `(targetEnd, posEnd)`.
     * Linear parallel translation for component-to-component navigation on the same side,
     * with graceful outward arc only when inverting between Top and Bottom.
     */
    const animateCameraTo = useCallback(
        (targetEnd: THREE.Vector3, posEnd: THREE.Vector3, durationMs = 380) => {
            const cam = cameraRef.current;
            const ctrl = controlsRef.current;
            const b = boundsRef.current;
            if (!cam || !ctrl) return;

            if (b) {
                ctrl.minDistance = Math.max(b.radius * 0.002, 0.00015);
                ctrl.maxDistance = Math.max(b.radius * 40, 25);
                ctrl.minPolarAngle = 0;
                ctrl.maxPolarAngle = Math.PI;
                syncDynamicPcbClipPlanes(cam, targetEnd, b.radius);
            }

            if (
                durationMs <= 0 ||
                (ctrl.target.distanceToSquared(targetEnd) < 1e-10 &&
                    cam.position.distanceToSquared(posEnd) < 1e-10)
            ) {
                transitionRef.current = null;
                ctrl.target.copy(targetEnd);
                cam.position.copy(posEnd);
                cam.lookAt(ctrl.target);
                ctrl.update();
                requestRenderRef.current?.(false);
                return;
            }

            const startTarget = ctrl.target.clone();
            const startPos = cam.position.clone();
            const endTarget = targetEnd.clone();
            const endPos = posEnd.clone();

            const startOffset = startPos.clone().sub(startTarget);
            const endOffset = endPos.clone().sub(endTarget);
            const startSph = new THREE.Spherical().setFromVector3(startOffset);
            const endSph = new THREE.Spherical().setFromVector3(endOffset);

            const POLE_EPS = 0.06;
            const startNearPole = startSph.phi < POLE_EPS || startSph.phi > Math.PI - POLE_EPS;
            const endNearPole = endSph.phi < POLE_EPS || endSph.phi > Math.PI - POLE_EPS;

            let startTheta = startSph.theta;
            let endTheta = endSph.theta;
            if (startNearPole && endNearPole) {
                // Pure Top <-> Bottom flip: keep azimuth fixed at front (+Z, theta=0) so the board tilts
                // smoothly straight over its front edge without any confusing sideways spin.
                startTheta = 0;
                endTheta = 0;
            }
            const rawDeltaTheta = endTheta - startTheta;
            const deltaTheta = Math.atan2(Math.sin(rawDeltaTheta), Math.cos(rawDeltaTheta));
            const phiDelta = Math.abs(endSph.phi - startSph.phi);
            const effectiveDuration =
                durationMs <= 0
                    ? 0
                    : phiDelta > Math.PI * 0.62
                      ? Math.max(durationMs, 800)
                      : Math.max(durationMs, 560);

            transitionRef.current = {
                active: true,
                startTime: typeof performance !== 'undefined' ? performance.now() : Date.now(),
                durationMs: effectiveDuration,
                startTarget,
                endTarget,
                startRadius: Math.max(startSph.radius, 1e-4),
                endRadius: Math.max(endSph.radius, 1e-4),
                startPhi: Math.max(0.001, Math.min(Math.PI - 0.001, startSph.phi)),
                endPhi: Math.max(0.001, Math.min(Math.PI - 0.001, endSph.phi)),
                startTheta,
                deltaTheta,
            };
            requestRenderRef.current?.(true);
        },
        []
    );

    const setCameraPreset = useCallback(
        (preset: 'iso' | 'top' | 'bottom', animate = true) => {
            const b = boundsRef.current;
            if (!b) return;
            setActivePreset(preset);
            updateViewportMeta({ pcb3dPreset: preset, pcb3dDistanceRatio: 1 });
            const dist = Math.max(b.radius * 2.65, 0.05);
            const targetPos = new THREE.Vector3();

            if (preset === 'top') {
                targetPos.set(b.center.x, b.center.y + dist, b.center.z + dist * 0.002);
            } else if (preset === 'bottom') {
                targetPos.set(b.center.x, b.center.y - dist, b.center.z + dist * 0.002);
            } else {
                targetPos.set(
                    b.center.x + dist * 0.62,
                    b.center.y + dist * 0.76,
                    b.center.z + dist * 0.62
                );
            }

            animateCameraTo(b.center, targetPos, animate ? 640 : 0);
        },
        [animateCameraTo, updateViewportMeta]
    );

    const pcbGitVcs = useEcadGitVcs(
        project?.project_root,
        'pcb',
        `${project?.pcb_path ?? ''}::${pcb3dRevision ?? ''}`
    );

    const handleToggleGitPanel = useCallback(() => {
        if (isInspectorOpen && inspectorTab === 'git') {
            setInspectorOpen(false);
        } else {
            setInspectorTab('git');
            setInspectorOpen(true);
        }
    }, [inspectorTab, isInspectorOpen, setInspectorOpen, setInspectorTab]);

    const handlePcbGitUndo = useCallback(async () => {
        const root = project?.project_root;
        if (!root || pcbGitVcs.isBusy || !pcbGitVcs.historyState?.can_undo) return;
        pcbGitVcs.setIsBusy(true);
        cancelPendingInteractivePcbTimers();
        try {
            const next = await undoEcadGitDomain(root, 'pcb');
            if (next) {
                const changed = next.restored_primary_file
                    ? [next.restored_primary_file]
                    : project?.pcb_path
                    ? [project.pcb_path]
                    : undefined;
                await refreshActiveProject(true, changed);
                await renderPcb3d(true, { background: true });
            }
        } finally {
            pcbGitVcs.setIsBusy(false);
        }
    }, [pcbGitVcs, project?.pcb_path, project?.project_root, refreshActiveProject, renderPcb3d]);

    const handlePcbGitRedo = useCallback(async () => {
        const root = project?.project_root;
        if (!root || pcbGitVcs.isBusy || !pcbGitVcs.historyState?.can_redo) return;
        pcbGitVcs.setIsBusy(true);
        cancelPendingInteractivePcbTimers();
        try {
            const next = await redoEcadGitDomain(root, 'pcb');
            if (next) {
                const changed = next.restored_primary_file
                    ? [next.restored_primary_file]
                    : project?.pcb_path
                    ? [project.pcb_path]
                    : undefined;
                await refreshActiveProject(true, changed);
                await renderPcb3d(true, { background: true });
            }
        } finally {
            pcbGitVcs.setIsBusy(false);
        }
    }, [pcbGitVcs, project?.pcb_path, project?.project_root, refreshActiveProject, renderPcb3d]);

    const useGitHistoryForPcb = Boolean(project?.project_root && (pcbGitVcs.historyState?.total_versions ?? 0) > 0);
    const effectivePcbCanUndo = useGitHistoryForPcb
        ? Boolean(pcbGitVcs.historyState?.can_undo && !pcbGitVcs.isBusy)
        : false;
    const effectivePcbCanRedo = useGitHistoryForPcb
        ? Boolean(pcbGitVcs.historyState?.can_redo && !pcbGitVcs.isBusy)
        : false;

    const placementCtrl = usePcb3dPlacementController({
        isActive,
        isSnipLocked,
        project,
        netlist,
        selectedRef,
        selectRef,
        pcbPlacementDirty,
        isRoutingDeferredPcb,
        commitPcb3dFootprintMoves,
        autoArrangePcb3d,
        runDeferredPcbRouting,
        navMode,
        modelReadyToken,
        sceneRef,
        cameraRef,
        controlsRef,
        substrateBoxRef,
        boundsRef,
        boardToWorldRef,
        dynamicPartGroupsRef,
        componentBoxesRef,
        componentHighlightGeosRef,
        componentSidesRef,
        animateCameraTo,
        setActivePreset,
        skipNextCameraFocusRef,
        requestRenderRef,
        gitCanUndo: useGitHistoryForPcb ? effectivePcbCanUndo : undefined,
        gitCanRedo: useGitHistoryForPcb ? effectivePcbCanRedo : undefined,
        onGitUndo: useGitHistoryForPcb ? () => { void handlePcbGitUndo(); } : undefined,
        onGitRedo: useGitHistoryForPcb ? () => { void handlePcbGitRedo(); } : undefined,
        copperIndexRef: pcbBakedCopperIndexRef,
    });
    const placementCtrlRef = useRef(placementCtrl);
    placementCtrlRef.current = placementCtrl;
    const liveAutoLayoutGroupRef = useRef<THREE.Group | null>(null);
    const livePlacementAnimRef = useRef<Pcb3dLivePlacementAnimator | null>(null);
    const liveTraceAnimRef = useRef<Pcb3dLiveTraceAnimator | null>(null);
    const liveOverlayBoundsRef = useRef<{ center: THREE.Vector3; radius: number; substrateMidY: number } | null>(null);
    const pendingPostAutoLayoutIsoRef = useRef<boolean>(false);
    const prevAutoLayoutStageRef = useRef<number>(0);

    useEffect(() => {
        const scene = sceneRef.current;
        if (!scene) return;
        let group = liveAutoLayoutGroupRef.current;
        if (!group) {
            group = new THREE.Group();
            group.name = '__arc_live_auto_layout_copper__';
            scene.add(group);
            liveAutoLayoutGroupRef.current = group;
        }
        if (!livePlacementAnimRef.current) {
            livePlacementAnimRef.current = new Pcb3dLivePlacementAnimator();
        }
        if (!liveTraceAnimRef.current) {
            liveTraceAnimRef.current = new Pcb3dLiveTraceAnimator();
        }
        const { liveBounds, animating } = applyAutoLayoutSnapshotToReal3dScene({
            snapshot: liveBuildSnapshot,
            targetGroup: group,
            boardToWorld: boardToWorldRef.current,
            dynamicPartGroups: dynamicPartGroupsRef.current,
            componentBoxes: componentBoxesRef.current,
            componentHighlightGeometries: componentHighlightGeosRef.current,
            poseMap: placementCtrlRef.current.poseMapRef.current,
            footprints: project?.pcb_footprints,
            componentSides: componentSidesRef.current,
            hideRoutes: isAutoPlacementStage,
            hideParts: !isEffectiveShowParts,
            scene,
            placementAnimator: livePlacementAnimRef.current,
            traceAnimator: liveTraceAnimRef.current,
        });
        liveOverlayBoundsRef.current = liveBounds;
        if (liveBounds) {
            boundsRef.current = liveBounds;
        }
        requestRenderRef.current?.(animating || Boolean(livePlacementAnimRef.current?.isActive()) || Boolean(liveTraceAnimRef.current?.isActive()));
    }, [liveBuildSnapshot, modelReadyToken, project?.pcb_footprints, isAutoPlacementStage, isEffectiveShowParts]);

    // Auto Layout Camera Choreography:
    // - Always stay in 3D Rotate mode (never force Pan Hand mode).
    // - Switch smoothly to Top View when Auto Placement finishes and Routing (Stage 4) begins.
    // - Switch smoothly back to Isometric 3D View when Routing finishes (Stage 6+) and once final GLB loads.
    useEffect(() => {
        const curStage = autoLayoutProgress?.stage ?? 0;
        const prevStage = prevAutoLayoutStageRef.current;
        prevAutoLayoutStageRef.current = curStage;
        if (!isActive || isSnipLocked) return;

        if (curStage === 3 && prevStage !== 3) {
            setIsEditMode(false);
            setNavMode('rotate');
            if (placementCtrlRef.current.lockSide !== 'free') {
                placementCtrlRef.current.handleChangeLockSide('free');
            }
            if (liveOverlayBoundsRef.current) {
                boundsRef.current = liveOverlayBoundsRef.current;
            }
            setCameraPreset('iso', true);
            return;
        }
        if (curStage === 4 && prevStage !== 4) {
            livePlacementAnimRef.current?.snapAllToFinal(false);
            setIsEditMode(false);
            setNavMode('pan');
            if (placementCtrlRef.current.lockSide !== 'free') {
                placementCtrlRef.current.handleChangeLockSide('free');
            }
            if (liveOverlayBoundsRef.current) {
                boundsRef.current = liveOverlayBoundsRef.current;
            }
            setCameraPreset('top', true);
            pendingPostAutoLayoutIsoRef.current = true;
            return;
        }

        if ((prevStage === 4 || prevStage === 5) && (curStage >= 6 || curStage === 0)) {
            setIsEditMode(false);
            setNavMode('rotate');
            if (placementCtrlRef.current.lockSide !== 'free') {
                placementCtrlRef.current.handleChangeLockSide('free');
            }
            if (liveOverlayBoundsRef.current) {
                boundsRef.current = liveOverlayBoundsRef.current;
            }
            setCameraPreset('iso', true);
            pendingPostAutoLayoutIsoRef.current = true;
        }
    }, [autoLayoutProgress?.stage, isActive, isSnipLocked, setCameraPreset]);

    useEffect(() => {
        const camY = cameraRef.current?.position.y ?? 0;
        if (gridRef.current && boundsRef.current && cameraRef.current) {
            gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */
        }
        syncPcb3dBoardGridOverlay(boardGridRef.current, {
            showGrid: !liveOverlayBoundsRef.current && (placementCtrl.showGrid),
            gridStepMm: placementCtrl.gridStepMm,
            lockSide: placementCtrl.lockSide,
            cameraY: camY,
        });
        requestRenderRef.current?.(true);
    }, [placementCtrl.showGrid, placementCtrl.gridStepMm, placementCtrl.lockSide]);

    const zoomByFactor = useCallback(
        (distanceScale: number, anchorX?: number, anchorY?: number, viewportW?: number, viewportH?: number) => {
            const cam = cameraRef.current;
            const ctrl = controlsRef.current;
            if (!cam || !ctrl) return;
            transitionRef.current = null;
            if (
                applyCadCursorAnchoredZoom({
                    camera: cam,
                    target: ctrl.target,
                    minDistance: ctrl.minDistance,
                    maxDistance: ctrl.maxDistance,
                    distanceScale,
                    anchorX,
                    anchorY,
                    viewportW,
                    viewportH,
                })
            ) {
                ctrl.update();
                requestRenderRef.current?.(true);
            }
        },
        []
    );

    useImperativeHandle(
        ref,
        () => ({
            zoomBy: (factor: number) => {
                zoomByFactor(factor);
            },
            resetCamera: () => {
                selectRef(null);
                selectNet(null);
                setCameraPreset('iso', true);
            },
            setCameraPreset: (preset: 'iso' | 'top' | 'bottom') => {
                setCameraPreset(preset, true);
            },
        }),
        [zoomByFactor, setCameraPreset, selectRef, selectNet]
    );

    // 1. Persistent WebGLRenderer, Scene, Camera, Lighting, and Input Controls (initialized once)
    useEffect(() => {
        const host = mountRef.current;
        if (!host) return;

        const stageKey = forceBareBoard ? 'pcb3d:bare' : 'pcb3d:full';
        const parked = acquireParkedPcb3dStage(stageKey);
        let contextLost = false;

        let scene: THREE.Scene;
        let camera: THREE.PerspectiveCamera;
        let renderer: THREE.WebGLRenderer;
        let controls: OrbitControls;

        if (parked && parked.renderer && parked.scene && parked.camera && parked.controls) {
            scene = parked.scene;
            camera = parked.camera;
            renderer = parked.renderer;
            controls = parked.controls;
            lightingRigRef.current = parked.lightingRig;
            batchedRootRef.current = parked.batchedRoot;
            gridRef.current = parked.grid;
            const parkedBg = scene.getObjectByName(PCB3D_BOARD_GRID_NAME);
            boardGridRef.current = (parkedBg?.userData?.__pcb3dBoardGridOverlay as Pcb3dBoardGridOverlay | undefined) ?? null;
            substrateBoxRef.current = parked.substrateBox;
            componentBoxesRef.current = parked.componentBoxes;
            componentHighlightGeosRef.current = parked.componentHighlightGeometries;
            componentSidesRef.current = parked.componentSides;
            boardToWorldRef.current = parked.boardToWorld || null;
            dynamicPartGroupsRef.current = parked.dynamicPartGroups || new Map();
            loadedGlbKeyRef.current = parked.loadedGlbKey;
            if (parked.loadedGlbKey) {
                lastLoadedPathRef.current = parked.loadedGlbKey.split('::')[0] || null;
            }
            const w = Math.max(host.clientWidth, 1);
            const h = Math.max(host.clientHeight, 1);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            const nativeDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
            if (isSoftwareGl) {
                dprConfigRef.current = { interactiveDpr: 0.75, settledDpr: 0.95 };
            } else if (detectIntegratedWebglGpu(renderer)) {
                const stableDpr = Math.min(nativeDpr, 1.1);
                dprConfigRef.current = { interactiveDpr: stableDpr, settledDpr: stableDpr };
            }
            renderer.setPixelRatio(dprConfigRef.current.settledDpr);
            renderer.setSize(w, h, false);
        } else {
            scene = new THREE.Scene();
            scene.background = new THREE.Color(0x12151d);

            camera = new THREE.PerspectiveCamera(
                45,
                Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1),
                0.0002,
                100
            );
            camera.position.set(0.25, 0.25, 0.25);

            renderer = new THREE.WebGLRenderer({
                antialias: !isSoftwareGl,
                powerPreference: 'default',
                preserveDrawingBuffer: false,
                alpha: false,
                stencil: false,
            });
            renderer.setPixelRatio(dprConfigRef.current.settledDpr);
            renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1), false);
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.toneMappingExposure = 1.08;
            renderer.shadowMap.enabled = false;

            controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = !isSoftwareGl;
            controls.dampingFactor = 0.22;
            controls.zoomToCursor = true;
            controls.screenSpacePanning = true;
            controls.zoomSpeed = 1.25;
            controls.rotateSpeed = 0.9;
            controls.panSpeed = 0.95;
            controls.minPolarAngle = 0;
            controls.maxPolarAngle = Math.PI;
            controls.minDistance = 0.00015;
            controls.maxDistance = 25;

            lightingRigRef.current = applyPcb3dStudioLighting(renderer, scene, isSoftwareGl);
            loadedGlbKeyRef.current = null;
        }

        sceneRef.current = scene;
        const choreoSession = new Pcb3dChoreographySession();
        choreoSession.attachToScene(scene);
        choreoSessionRef.current = choreoSession;
        const powerOverlay = new Pcb3dPowerThermalOverlay();
        scene.add(powerOverlay.group);
        powerThermalOverlayRef.current = powerOverlay;
        cameraRef.current = camera;
        rendererRef.current = renderer;
        controlsRef.current = controls;

        renderer.domElement.style.width = '100%';
        renderer.domElement.style.height = '100%';
        renderer.domElement.style.display = 'block';
        host.innerHTML = '';
        host.appendChild(renderer.domElement);

        // Recover gracefully from GPU driver resets / tab-switch WebGL context loss
        const handleWebGlContextLost = (e: Event) => {
            e.preventDefault();
            contextLost = true;
            invalidateParkedPcb3dStage(stageKey);
            console.warn('[Pcb3DViewer] WebGL context lost — pausing renders until restored');
        };
        const handleWebGlContextRestored = () => {
            contextLost = false;
            console.info('[Pcb3DViewer] WebGL context restored — re-rendering scene');
            renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1), false);
            renderer.render(scene, camera);
        };
        renderer.domElement.addEventListener('webglcontextlost', handleWebGlContextLost, false);
        renderer.domElement.addEventListener('webglcontextrestored', handleWebGlContextRestored, false);

        let disposed = false;
        let rafId = 0;
        let settleTimer: ReturnType<typeof setTimeout> | null = null;
        let needsRender = false;
        let pendingDpr = dprConfigRef.current.settledDpr;

        const applyDprIfNeeded = (targetDpr: number) => {
            if (Math.abs(renderer.getPixelRatio() - targetDpr) < 0.02) return;
            renderer.setPixelRatio(targetDpr);
            const w = host.clientWidth;
            const h = host.clientHeight;
            if (w > 0 && h > 0) {
                renderer.setSize(w, h, false);
            }
        };

        let inRenderTick = false;
        let isControlsDragging = false;
        const dampingTracker = createCad3dDampingTracker();
        const framePacer = createCad3dFramePacer(isSoftwareGl || detectIntegratedWebglGpu(renderer));

        const markPresetCustom = () => {
            setActivePreset((prev) => (prev === null ? prev : null));
            const st = useEcadStore.getState();
            if (st.viewportMeta.pcb3dPreset !== 'custom') {
                st.updateViewportMeta({ pcb3dPreset: 'custom' });
            }
        };

        const syncCompassNeedle = () => {
            const el = compassNeedleRef.current;
            if (!el) return;
            const t = compassTmpRef.current;
            const signZ = Math.sign(boardToWorldRef.current?.scaleZ ?? 1) || 1;
            t.north.set(0, 0, -signZ).normalize();
            camera.updateMatrixWorld();
            const me = camera.matrixWorld.elements;
            t.right.set(me[0], me[1], me[2]).normalize();
            t.up.set(me[4], me[5], me[6]).normalize();
            const deg = (Math.atan2(t.north.dot(t.right), t.north.dot(t.up)) * 180) / Math.PI;
            el.style.transform = `rotate(${deg.toFixed(1)}deg)`;
        };

        const markerLiveBox = new THREE.Box3();

        const syncSelected3dNameMarker = () => {
            const marker = selectedNameMarkerRef.current;
            if (!marker) return;
            const upper = marker.reference;
            let liveBox: THREE.Box3 | null = null;
            const dyn = dynamicPartGroupsRef.current.get(upper);
            if (dyn && dyn.group.visible) {
                dyn.group.updateWorldMatrix(true, true);
                markerLiveBox.setFromObject(dyn.group);
                if (!markerLiveBox.isEmpty()) {
                    liveBox = markerLiveBox;
                }
            }
            if (!liveBox) {
                const cached = componentBoxesRef.current.get(upper);
                if (cached && !cached.isEmpty()) {
                    liveBox = cached;
                }
            }
            syncPcb3dSelectedNameMarkerVisibility(marker, {
                camera,
                componentBox: liveBox,
                substrateMidY: boundsRef.current?.substrateMidY ?? 0,
                hidden: Boolean(draggingCompRef.current || isSnipLockedRef.current),
            });
        };

        const renderTick = () => {
            rafId = 0;
            if (disposed || !isActiveRef.current) return;
            inRenderTick = true;
            try {
                let transitionAnimating = false;
                const tr = transitionRef.current;
                if (tr && tr.active) {
                    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const rawT = Math.min(1, Math.max(0, (now - tr.startTime) / Math.max(tr.durationMs, 1)));
                    // Silky cubic ease-in-out for calm, predictable orbital camera transitions
                    const ease =
                        rawT < 0.5
                            ? 4 * rawT * rawT * rawT
                            : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

                    controls.target.lerpVectors(tr.startTarget, tr.endTarget, ease);

                    const curRadius = tr.startRadius * Math.pow(tr.endRadius / tr.startRadius, ease);
                    const curPhi = Math.max(
                        0.001,
                        Math.min(Math.PI - 0.001, tr.startPhi + (tr.endPhi - tr.startPhi) * ease)
                    );
                    const curTheta = tr.startTheta + tr.deltaTheta * ease;
                    const curOffset = new THREE.Vector3().setFromSphericalCoords(curRadius, curPhi, curTheta);
                    camera.position.copy(controls.target).add(curOffset);
                    camera.lookAt(controls.target);
                    if (boundsRef.current) {
                        syncDynamicPcbClipPlanes(camera, controls.target, boundsRef.current.radius);
                    }

                    if (rawT >= 1) {
                        transitionRef.current = null;
                        controls.update();
                        scheduleSettledHighDpiFrame();
                    } else {
                        transitionAnimating = true;
                    }
                    needsRender = true;
                }

                let choreoAnimating = false;
                if (choreoSessionRef.current) {
                    const choreoSt = useEcadChoreographyStore.getState();
                    if (isSnipLockedRef.current) {
                        choreoSessionRef.current.resetDynamicPartGroups(dynamicPartGroupsRef.current);
                        choreoSessionRef.current.clearRoutingMeshes();
                    } else {
                        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                        const res = choreoSessionRef.current.tick({
                            nowMs,
                            boardToWorld: boardToWorldRef.current,
                            boardRadius: boundsRef.current?.radius ?? 0.05,
                            dynamicPartGroups: dynamicPartGroupsRef.current,
                            placement: choreoSt.pcbPlacement,
                            routing: choreoSt.pcbRouting,
                        });
                        choreoAnimating = res.active;
                        if (res.placementDone && choreoSt.pcbPlacement) {
                            choreoSt.completeTimeline('placement', choreoSt.pcbPlacement.id);
                        }
                        if (res.routingDone && choreoSt.pcbRouting) {
                            choreoSt.completeTimeline('routing', choreoSt.pcbRouting.id);
                        }
                    }
                }
                if (powerThermalOverlayRef.current?.isAnimating()) {
                    const pNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    if (powerThermalOverlayRef.current.tick(isSnipLockedRef.current ? 0 : pNow)) {
                        choreoAnimating = !isSnipLockedRef.current;
                    }
                }
                if (liveTraceAnimRef.current && !isSnipLockedRef.current) {
                    const trNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    if (liveTraceAnimRef.current.tick(trNowMs)) {
                        choreoAnimating = true;
                    }
                }
                if (livePlacementAnimRef.current) {
                    if (isSnipLockedRef.current) {
                        livePlacementAnimRef.current.snapAllToFinal(false);
                    } else {
                        const liveNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                        if (livePlacementAnimRef.current.tick(liveNowMs)) {
                            choreoAnimating = true;
                        }
                    }
                }

                const dampingStep = transitionAnimating
                    ? { moved: false, keepAlive: false }
                    : dampingTracker.step(camera, controls, isControlsDragging);
                const dampingMoved = dampingStep.moved;
                if (dampingMoved && compare3dOpenRef.current && !isApplyingCompareFrom2dRef.current) {
                    sync2dFrom3dCompareRef.current?.(true);
                }
                if (transitionAnimating || choreoAnimating || dampingMoved || needsRender) {
                    const nowFrameMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const isSettledOneShot = !transitionAnimating && !choreoAnimating && !dampingStep.keepAlive && !isControlsDragging;
                    const paceMode = isSettledOneShot ? 'immediate' : isControlsDragging ? 'interact' : 'animate';
                    if (framePacer.shouldRender(nowFrameMs, paceMode)) {
                        needsRender = false;
                        if (boundsRef.current) {
                            syncDynamicPcbClipPlanes(camera, controls.target, boundsRef.current.radius);
                            if (gridRef.current) {
                                gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */
                            }
                            syncPcb3dBoardGridOverlay(boardGridRef.current, {
                                showGrid: !liveOverlayBoundsRef.current && (placementCtrlRef.current?.showGrid ?? true),
                                gridStepMm: placementCtrlRef.current?.gridStepMm ?? 0.1,
                                lockSide: placementCtrlRef.current?.lockSide ?? 'free',
                                cameraY: camera.position.y,
                            });
                        }
                        applyDprIfNeeded(pendingDpr);
                        syncSelected3dNameMarker();
                        const tRender0 = typeof performance !== 'undefined' ? performance.now() : nowFrameMs;
                        renderer.render(scene, camera);
                        const tRender1 = typeof performance !== 'undefined' ? performance.now() : tRender0;
                        framePacer.recordRender(tRender1, tRender1 - tRender0);
                        syncCompassNeedle();
                    } else {
                        needsRender = true;
                    }
                }

                if ((transitionAnimating || choreoAnimating || dampingStep.keepAlive || needsRender) && !rafId) {
                    rafId = requestAnimationFrame(renderTick);
                }
            } finally {
                inRenderTick = false;
            }
        };

        const scheduleSettledHighDpiFrame = () => {
            if (settleTimer) clearTimeout(settleTimer);
            settleTimer = setTimeout(() => {
                settleTimer = null;
                if (disposed || !isActiveRef.current) return;
                if (isControlsDragging || transitionRef.current?.active) {
                    scheduleSettledHighDpiFrame();
                    return;
                }
                pendingDpr = dprConfigRef.current.settledDpr;
                if (compare3dOpenRef.current && !isApplyingCompareFrom2dRef.current) {
                    sync2dFrom3dCompareRef.current?.(false);
                }
                const b = boundsRef.current;
                if (b) {
                    const dist = camera.position.distanceTo(controls.target);
                    const baseDist = Math.max(b.radius * 2.25, 0.05);
                    const nextRatio = Math.round((dist / baseDist) * 100) / 100;
                    const st = useEcadStore.getState();
                    if (st.viewportMeta.pcb3dDistanceRatio !== nextRatio) {
                        st.updateViewportMeta({ pcb3dDistanceRatio: nextRatio });
                    }
                }
                needsRender = true;
                if (!inRenderTick && !rafId) {
                    rafId = requestAnimationFrame(renderTick);
                }
            }, 130);
        };

        const requestRender = (interactive = false) => {
            if (disposed || !isActiveRef.current) return;
            const autoLayoutActive = Boolean(
                useEcadStore.getState().autoLayoutProgress || useEcadStore.getState().liveBuildSnapshot,
            );
            if (autoLayoutActive) {
                pendingDpr = Math.min(dprConfigRef.current.interactiveDpr, 1.0);
            } else if (interactive) {
                pendingDpr = dprConfigRef.current.interactiveDpr;
                if (!isControlsDragging) {
                    scheduleSettledHighDpiFrame();
                }
            } else if (!isControlsDragging && !settleTimer) {
                pendingDpr = dprConfigRef.current.settledDpr;
            }
            needsRender = true;
            if (!inRenderTick && !rafId) {
                rafId = requestAnimationFrame(renderTick);
            }
        };
        requestRenderRef.current = requestRender;

        const handleControlStart = () => {
            isControlsDragging = true;
            if (settleTimer) {
                clearTimeout(settleTimer);
                settleTimer = null;
            }
            useEcadChoreographyStore.getState().cancelCameraFollow('pcb');
            transitionRef.current = null;
            markPresetCustom();
            requestRender(true);
        };
        const handleControlChange = () => {
            if (compare3dOpenRef.current && !isApplyingCompareFrom2dRef.current) {
                sync2dFrom3dCompareRef.current?.(true);
            }
            if (!inRenderTick) requestRender(true);
        };
        const handleControlEnd = () => {
            isControlsDragging = false;
            if (compare3dOpenRef.current && !isApplyingCompareFrom2dRef.current) {
                sync2dFrom3dCompareRef.current?.(false);
            }
            scheduleSettledHighDpiFrame();
        };
        let cancelActivePartDrag: (() => void) | null = null;
        const handleWindowDragReset = () => {
            cancelActivePartDrag?.();
            if (isControlsDragging) {
                isControlsDragging = false;
                scheduleSettledHighDpiFrame();
            }
        };

        controls.addEventListener('start', handleControlStart);
        controls.addEventListener('change', handleControlChange);
        controls.addEventListener('end', handleControlEnd);
        window.addEventListener('blur', handleWindowDragReset);
        window.addEventListener('pointercancel', handleWindowDragReset);

        const domEl = renderer.domElement;
        const detachNavigation = attachCad3dNavigation({
            dom: domEl,
            getCamera: () => camera,
            controls,
            isLocked: () => isSnipLockedRef.current,
            getNavMode: () => navModeRef.current,
            canOrbit: () =>
                !compare3dOpenRef.current &&
                (placementCtrlRef.current?.lockSideRef.current ?? 'free') === 'free',
            clearTransition: () => { transitionRef.current = null; },
            onUserNavigate: () => {
                if (compare3dOpenRef.current && !isApplyingCompareFrom2dRef.current) {
                    sync2dFrom3dCompareRef.current?.(true);
                } else {
                    markPresetCustom();
                }
                if (!isControlsDragging) {
                    scheduleSettledHighDpiFrame();
                }
            },
            onRotateBlocked: (reason) => {
                triggerNavModeAssistBlinkRef.current(reason);
            },
            requestRender,
        });

        const updateHoverOverlay = (refKey: string | null, side: 'top' | 'bottom') => {
            clearHoverHighlightGroup();
            if (!refKey || (selectedRefRef.current && selectedRefRef.current.toUpperCase() === refKey.toUpperCase())) {
                requestRender(false);
                return;
            }
            const upper = refKey.toUpperCase();
            const box = componentBoxesRef.current.get(upper);
            if (!box || box.isEmpty()) {
                requestRender(false);
                return;
            }
            const hoverMat = new THREE.MeshStandardMaterial({
                color: side === 'bottom' ? 0xfbbf24 : 0x38bdf8,
                emissive: side === 'bottom' ? 0xd97706 : 0x0284c7,
                emissiveIntensity: 0.55,
                roughness: 0.25,
                metalness: 0.15,
                transparent: true,
                opacity: 0.45,
                polygonOffset: true,
                polygonOffsetFactor: -1.4,
                polygonOffsetUnits: -1.4,
                side: THREE.FrontSide,
                depthWrite: false,
            });
            const compGeo = componentHighlightGeosRef.current.get(upper);
            let mesh: THREE.Mesh;
            if (compGeo) {
                mesh = new THREE.Mesh(compGeo, hoverMat);
                mesh.userData = { ownsGeometry: false };
            } else {
                const size = box.getSize(new THREE.Vector3());
                const center = box.getCenter(new THREE.Vector3());
                const fallbackGeo = new THREE.BoxGeometry(
                    Math.max(size.x * 1.03, 0.0008),
                    Math.max(size.y * 1.03, 0.0004),
                    Math.max(size.z * 1.03, 0.0008)
                );
                fallbackGeo.translate(center.x, center.y, center.z);
                mesh = new THREE.Mesh(fallbackGeo, hoverMat);
                mesh.userData = { ownsGeometry: true };
            }
            mesh.renderOrder = 9;
            const grp = new THREE.Group();
            grp.add(mesh);
            hoverHighlightGroupRef.current = grp;
            scene.add(grp);
            requestRender(false);
        };

        const updateNetHoverOverlay = (netName: string | null) => {
            clearHoverHighlightGroup();
            if (!netName || (selectedNetRef.current && selectedNetRef.current.toUpperCase() === netName.toUpperCase())) {
                requestRender(false);
                return;
            }
            const built = buildPcb3dNetCopperHighlightGroup({
                netName,
                mode: 'hover',
                copperIndex: pcbCopperIndexRef.current,
                boardToWorld: boardToWorldRef.current,
                footprints: projectRef.current?.pcb_footprints,
                netlist: netlistRef.current,
            });
            if (built.group.children.length > 0) {
                hoverHighlightGroupRef.current = built.group;
                scene.add(built.group);
            }
            requestRender(false);
        };

        let lastHoveredRefKey: string | null = null;
        let lastHoveredNetKey: string | null = null;
        let hoverRafId = 0;
        let lastHoverPickMs = 0;
        let pendingHoverClient: { x: number; y: number } | null = null;
        let pointerDownInfo: { x: number; y: number; button: number } | null = null;

        const clearHoverState = () => {
            pendingHoverClient = null;
            if (hoverRafId) {
                cancelAnimationFrame(hoverRafId);
                hoverRafId = 0;
            }
            if (domEl.style.cursor) domEl.style.cursor = '';
            if (lastHoveredRefKey !== null || lastHoveredNetKey !== null) {
                lastHoveredRefKey = null;
                lastHoveredNetKey = null;
                updateHoverOverlay(null, 'top');
            }
            setHoveredComp((prev) => (prev ? null : prev));
            setHoveredNet((prev) => (prev ? null : prev));
        };
        clearHoverStateRef.current = clearHoverState;

        const pickAtClient = (clientX: number, clientY: number) => {
            const rect = domEl.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            const localX = clientX - rect.left;
            const localY = clientY - rect.top;
            const ndcX = (localX / rect.width) * 2 - 1;
            const ndcY = -(localY / rect.height) * 2 + 1;
            const hit = pickPcb3dComponentAtNdc({
                ndcX,
                ndcY,
                camera,
                componentBoxes: componentBoxesRef.current,
                componentGeometries: componentHighlightGeosRef.current,
                componentSides: componentSidesRef.current,
                substrateBox: substrateBoxRef.current,
                isXray: pcb3dXrayRef.current || Boolean(selectedNetRef.current),
                showParts: pcb3dShowPartsRef.current,
                visibleRefs: visibleRefsForSelectedNetRef.current,
            });
            return hit ? { hit, localX, localY, rect } : null;
        };

        const pickTraceAtClient = (clientX: number, clientY: number) => {
            const rect = domEl.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            const localX = clientX - rect.left;
            const localY = clientY - rect.top;
            const ndcX = (localX / rect.width) * 2 - 1;
            const ndcY = -(localY / rect.height) * 2 + 1;
            const hit = pickPcb3dNetTraceAtNdc({
                ndcX,
                ndcY,
                camera,
                copperIndex: pcbCopperIndexRef.current,
                boardToWorld: boardToWorldRef.current,
                isXray: pcb3dXrayRef.current,
                isolatedNet: useEcadStore.getState().pcb3dDimOthers ? selectedNetRef.current : null,
            });
            return hit ? { hit, localX, localY, rect } : null;
        };

        let activePartDrag: {
            pointerId: number;
            primaryRef: string;
            startClientX: number;
            startClientY: number;
            startBoardX: number;
            startBoardY: number;
            startPoses: Array<{
                reference: string;
                x: number;
                y: number;
                rotation: number;
                width: number;
                height: number;
            }>;
            movingSet: Set<string>;
            initialBoardPoses: Map<string, Pcb3dFootprintMove>;
            selectedOnDown: boolean;
            hasMoved: boolean;
            lastSnappedDx: number;
            lastSnappedDy: number;
            lastMoves: Pcb3dFootprintMove[];
        } | null = null;
        let partDragRafId = 0;
        let pendingPartDragClient: { x: number; y: number } | null = null;

        cancelActivePartDrag = () => {
            if (!activePartDrag) return;
            if (partDragRafId) {
                cancelAnimationFrame(partDragRafId);
                partDragRafId = 0;
            }
            const aborted = activePartDrag;
            activePartDrag = null;
            pendingPartDragClient = null;
            setInteractivePcbDragActive(false);
            setDraggingComp(null);
            domEl.style.cursor = 'grab';
            controls.enabled = isActiveRef.current && !isSnipLockedRef.current;
            placementCtrlRef.current?.setActiveGuides([]);
            if (aborted.hasMoved && aborted.lastMoves.length > 0) {
                const beforeMoves = aborted.lastMoves
                    .map((m) => aborted.initialBoardPoses.get(m.reference))
                    .filter((m): m is Pcb3dFootprintMove => Boolean(m));
                placementCtrlRef.current?.recordPlacementHistory(beforeMoves, aborted.lastMoves);
                placementCtrlRef.current?.applyMovesLiveAndCommit(aborted.lastMoves, true);
            } else {
                clearLiveDragFootprintProxies(dynamicPartGroupsRef.current, {
                    refs: aborted.movingSet,
                    onlyIfAtInitPose: placementCtrlRef.current?.poseMapRef.current,
                });
            }
        };

        let dragWiggleTrack: {
            active: boolean;
            button: number;
            startX: number;
            startY: number;
            lastX: number;
            lastY: number;
            dirX: number;
            dirY: number;
            reversals: number;
            startedAt: number;
            triggered: boolean;
        } | null = null;

        const onPointerDown = (e: PointerEvent) => {
            if (!isActiveRef.current || isSnipLockedRef.current) return;
            const curLockedSide = placementCtrlRef.current?.lockSideRef.current || 'free';
            if ((e.button === 0 || e.button === 2) && (curLockedSide !== 'free' || navModeRef.current === 'pan')) {
                dragWiggleTrack = {
                    active: true,
                    button: e.button,
                    startX: e.clientX,
                    startY: e.clientY,
                    lastX: e.clientX,
                    lastY: e.clientY,
                    dirX: 0,
                    dirY: 0,
                    reversals: 0,
                    startedAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
                    triggered: false,
                };
            } else {
                dragWiggleTrack = null;
            }
            if (e.button !== 0) return;
            pointerDownInfo = { x: e.clientX, y: e.clientY, button: e.button };
            if (hoverHighlightGroupRef.current || lastHoveredRefKey !== null) {
                clearHoverState();
            }

            const pCtrl = placementCtrlRef.current;
            const lockedSide = pCtrl?.lockSideRef.current || 'free';
            if (lockedSide !== 'free' && pcb3dShowPartsRef.current && !e.shiftKey) {
                const res = pickAtClient(e.clientX, e.clientY);
                if (res && res.hit.side === lockedSide) {
                    const hitRef = res.hit.reference.trim().toUpperCase();
                    const boardPt = pCtrl.projectClientToBoardMm(e.clientX, e.clientY, domEl);
                    const fps = projectRef.current?.pcb_footprints || [];
                    const fpMap = new Map(fps.map((f) => [f.reference.trim().toUpperCase(), f]));
                    if (boardPt && fpMap.has(hitRef)) {
                        const curSel = pCtrl.effectiveSelectedRefsRef.current;
                        let movingRefs: string[];
                        const selectedOnDown = !curSel.includes(hitRef);
                        if (!selectedOnDown) {
                            movingRefs = curSel;
                        } else {
                            skipNextCameraFocusRef.current = true;
                            pCtrl.handleToggleMultiSelectRef(hitRef, false);
                            movingRefs = [hitRef];
                        }
                        const startPoses = movingRefs
                            .map((r) => fpMap.get(r))
                            .filter((f): f is NonNullable<typeof f> => Boolean(f))
                            .map((f) => ({
                                reference: f.reference.trim().toUpperCase(),
                                x: f.x,
                                y: f.y,
                                rotation: f.rotation || 0,
                                width: f.width,
                                height: f.height,
                            }));
                        if (startPoses.length > 0) {
                            setInteractivePcbDragActive(true);
                            syncLiveDragFootprintProxies({
                                activeRefs: startPoses.map((p) => p.reference),
                                dynamicPartGroups: dynamicPartGroupsRef.current,
                                boardToWorld: boardToWorldRef.current,
                                poseMap: pCtrl.poseMapRef.current,
                                footprints: fps,
                            });
                            const dragLabel = resolvePcb3dComponentLabel(
                                hitRef,
                                lockedSide === 'bottom' ? 'bottom' : 'top',
                                netlistRef.current?.components,
                                fps
                            );
                            const rect = domEl.getBoundingClientRect();
                            setDraggingComp({
                                reference: dragLabel.reference,
                                value: dragLabel.value,
                                footprint: dragLabel.footprint,
                                side: dragLabel.side,
                                x: Math.max(8, Math.min(rect.width - 210, e.clientX - rect.left + 14)),
                                y: Math.max(8, Math.min(rect.height - 42, e.clientY - rect.top - 36)),
                            });
                            activePartDrag = {
                                pointerId: e.pointerId,
                                primaryRef: hitRef,
                                startClientX: e.clientX,
                                startClientY: e.clientY,
                                startBoardX: boardPt.xMm,
                                startBoardY: boardPt.yMm,
                                startPoses,
                                movingSet: new Set(startPoses.map((p) => p.reference)),
                                initialBoardPoses: new Map(
                                    fps.map((f) => [
                                        f.reference.trim().toUpperCase(),
                                        { reference: f.reference.trim().toUpperCase(), x: f.x, y: f.y, rotation: f.rotation || 0 },
                                    ])
                                ),
                                selectedOnDown,
                                hasMoved: false,
                                lastSnappedDx: Number.NaN,
                                lastSnappedDy: Number.NaN,
                                lastMoves: [],
                            };
                            controls.enabled = false;
                            try {
                                domEl.setPointerCapture(e.pointerId);
                            } catch {}
                        }
                    }
                }
            }
        };

        const applyPendingPartDrag = () => {
            partDragRafId = 0;
            if (disposed || !activePartDrag || !pendingPartDragClient) return;
            const { x: clientX, y: clientY } = pendingPartDragClient;
            pendingPartDragClient = null;
            const pCtrl = placementCtrlRef.current;
            const curPt = pCtrl?.projectClientToBoardMm(clientX, clientY, domEl);
            if (!curPt || !pCtrl) return;

            const rawDx = curPt.xMm - activePartDrag.startBoardX;
            const rawDy = curPt.yMm - activePartDrag.startBoardY;
            const step = pCtrl.gridStepMmRef.current;
            const primaryStart =
                activePartDrag.startPoses.find((p) => p.reference === activePartDrag.primaryRef) ||
                activePartDrag.startPoses[0]!;
            const targetPrimaryX = snapToGridMm(primaryStart.x + rawDx, step);
            const targetPrimaryY = snapToGridMm(primaryStart.y + rawDy, step);
            const snappedDx = roundMm(targetPrimaryX - primaryStart.x);
            const snappedDy = roundMm(targetPrimaryY - primaryStart.y);

            if (snappedDx === activePartDrag.lastSnappedDx && snappedDy === activePartDrag.lastSnappedDy) {
                return;
            }
            activePartDrag.lastSnappedDx = snappedDx;
            activePartDrag.lastSnappedDy = snappedDy;

            const allFps = projectRef.current?.pcb_footprints || [];
            const primaryMeta =
                activePartDrag.startPoses.length === 1
                    ? allFps.find((f) => f.reference.trim().toUpperCase() === activePartDrag.primaryRef)
                    : undefined;
            const edgeSnap =
                primaryMeta && primaryMeta.is_edge_flush
                    ? pCtrl.computeMagneticEdgeFlushSnap(
                          primaryMeta,
                          targetPrimaryX,
                          targetPrimaryY,
                          primaryStart.rotation,
                          pCtrl.boardBoundsMm
                      )
                    : null;

            const finalPrimaryX = edgeSnap?.snapped ? edgeSnap.x : targetPrimaryX;
            const finalPrimaryY = edgeSnap?.snapped ? edgeSnap.y : targetPrimaryY;
            const finalPrimaryRot = edgeSnap?.snapped ? edgeSnap.rotation : primaryStart.rotation;
            const effDx = roundMm(finalPrimaryX - primaryStart.x);
            const effDy = roundMm(finalPrimaryY - primaryStart.y);

            const guides = pCtrl.computeSmartAlignmentGuides({
                primaryRef: activePartDrag.primaryRef,
                primaryX: finalPrimaryX,
                primaryY: finalPrimaryY,
                primaryWidth: primaryStart.width,
                primaryHeight: primaryStart.height,
                primaryRotation: finalPrimaryRot,
                movingRefs: activePartDrag.movingSet,
                allFootprints: allFps,
                side: pCtrl.lockSideRef.current === 'bottom' ? 'bottom' : 'top',
            });
            if (edgeSnap?.guide) {
                guides.push(edgeSnap.guide);
            }
            pCtrl.setActiveGuides(guides);

            const proposed: Pcb3dFootprintMove[] = activePartDrag.startPoses.map((p) => ({
                reference: p.reference,
                x: roundMm(p.x + effDx),
                y: roundMm(p.y + effDy),
                rotation: p.reference === activePartDrag.primaryRef ? finalPrimaryRot : p.rotation,
            }));
            const resolved = pCtrl.resolveAntiCollision(proposed).moves;
            activePartDrag.lastMoves = resolved;
            pCtrl.applyMovesVisualOnly(resolved);
            const rect = domEl.getBoundingClientRect();
            setDraggingComp((prev) =>
                prev
                    ? {
                          ...prev,
                          x: Math.max(8, Math.min(rect.width - 210, clientX - rect.left + 14)),
                          y: Math.max(8, Math.min(rect.height - 42, clientY - rect.top - 36)),
                      }
                    : prev
            );
        };

        const onPointerMove = (e: PointerEvent) => {
            if (activePartDrag) {
                if (!activePartDrag.hasMoved && Math.hypot(e.clientX - activePartDrag.startClientX, e.clientY - activePartDrag.startClientY) < 3) {
                    return;
                }
                activePartDrag.hasMoved = true;
                domEl.style.cursor = 'grabbing';
                pendingPartDragClient = { x: e.clientX, y: e.clientY };
                if (!partDragRafId) {
                    partDragRafId = requestAnimationFrame(applyPendingPartDrag);
                }
                return;
            }

            if (dragWiggleTrack && dragWiggleTrack.active && !dragWiggleTrack.triggered && e.buttons !== 0) {
                const lockedNow = (placementCtrlRef.current?.lockSideRef.current || 'free') !== 'free';
                const isPanNow = navModeRef.current === 'pan';
                if (lockedNow || isPanNow) {
                    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    if ((e.buttons & 2) !== 0 && lockedNow && Math.hypot(e.clientX - dragWiggleTrack.startX, e.clientY - dragWiggleTrack.startY) > 16) {
                        dragWiggleTrack.triggered = true;
                        triggerNavModeAssistBlinkRef.current('locked_side');
                    } else if ((e.buttons & 1) !== 0) {
                        const dx = e.clientX - dragWiggleTrack.lastX;
                        const dy = e.clientY - dragWiggleTrack.lastY;
                        if (Math.abs(dx) >= 10) {
                            const s = Math.sign(dx);
                            if (dragWiggleTrack.dirX !== 0 && s !== dragWiggleTrack.dirX) {
                                dragWiggleTrack.reversals += 1;
                            }
                            dragWiggleTrack.dirX = s;
                            dragWiggleTrack.lastX = e.clientX;
                        }
                        if (Math.abs(dy) >= 10) {
                            const s = Math.sign(dy);
                            if (dragWiggleTrack.dirY !== 0 && s !== dragWiggleTrack.dirY) {
                                dragWiggleTrack.reversals += 1;
                            }
                            dragWiggleTrack.dirY = s;
                            dragWiggleTrack.lastY = e.clientY;
                        }
                        if (dragWiggleTrack.reversals >= 1 && nowMs - dragWiggleTrack.startedAt <= 1500) {
                            dragWiggleTrack.triggered = true;
                            triggerNavModeAssistBlinkRef.current(lockedNow ? 'locked_side' : 'pan_mode');
                        }
                    }
                }
            }

            if (!isActiveRef.current || isSnipLockedRef.current || e.buttons !== 0) {
                clearHoverState();
                return;
            }

            pendingHoverClient = { x: e.clientX, y: e.clientY };
            const nowHover = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (hoverRafId || nowHover - lastHoverPickMs < 55) return;

            hoverRafId = requestAnimationFrame(() => {
                hoverRafId = 0;
                if (disposed || !pendingHoverClient) return;
                lastHoverPickMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const { x, y } = pendingHoverClient;
                pendingHoverClient = null;

                const compRes = pickAtClient(x, y);
                const traceRes = pickTraceAtClient(x, y);
                const preferTrace =
                    Boolean(traceRes) &&
                    (!compRes || traceRes!.hit.distance <= compRes.hit.distance + 0.00025);

                if (preferTrace && traceRes) {
                    const { hit, localX, localY, rect } = traceRes;
                    domEl.style.cursor = 'pointer';
                    const clampedX = Math.max(8, Math.min(rect.width - 190, localX + 14));
                    const clampedY = Math.max(8, Math.min(rect.height - 40, localY - 34));

                    if (lastHoveredNetKey !== hit.netName || lastHoveredRefKey !== null) {
                        lastHoveredRefKey = null;
                        lastHoveredNetKey = hit.netName;
                        updateNetHoverOverlay(hit.netName);
                    }
                    setHoveredComp((prev) => (prev ? null : prev));
                    setHoveredNet({
                        netName: hit.netName,
                        layer: hit.layer,
                        kind: hit.kind,
                        x: clampedX,
                        y: clampedY,
                    });
                    return;
                }

                if (!compRes) {
                    if (domEl.style.cursor) domEl.style.cursor = '';
                    if (lastHoveredRefKey !== null || lastHoveredNetKey !== null) {
                        lastHoveredRefKey = null;
                        lastHoveredNetKey = null;
                        updateHoverOverlay(null, 'top');
                    }
                    setHoveredComp((prev) => (prev ? null : prev));
                    setHoveredNet((prev) => (prev ? null : prev));
                    return;
                }

                const { hit, localX, localY, rect } = compRes;
                const lockedSide = placementCtrlRef.current?.lockSideRef.current || 'free';
                domEl.style.cursor = lockedSide !== 'free' && hit.side === lockedSide ? 'grab' : 'pointer';

                const label = resolvePcb3dComponentLabel(
                    hit.reference,
                    hit.side,
                    netlistRef.current?.components,
                    projectRef.current?.pcb_footprints
                );

                const clampedX = Math.max(8, Math.min(rect.width - 170, localX + 14));
                const clampedY = Math.max(8, Math.min(rect.height - 40, localY - 34));

                if (lastHoveredRefKey !== hit.reference || lastHoveredNetKey !== null) {
                    lastHoveredNetKey = null;
                    lastHoveredRefKey = hit.reference;
                    updateHoverOverlay(label.reference, label.side);
                }

                setHoveredNet((prev) => (prev ? null : prev));
                setHoveredComp({
                    reference: label.reference,
                    value: label.value,
                    footprint: label.footprint,
                    side: label.side,
                    x: clampedX,
                    y: clampedY,
                });
            });
        };

        const onPointerUp = (e: PointerEvent) => {
            if (activePartDrag) {
                if (partDragRafId) {
                    cancelAnimationFrame(partDragRafId);
                    partDragRafId = 0;
                }
                if (pendingPartDragClient && activePartDrag.hasMoved) {
                    applyPendingPartDrag();
                }
                pendingPartDragClient = null;
                const finished = activePartDrag;
                activePartDrag = null;
                setInteractivePcbDragActive(false);
                setDraggingComp(null);
                try {
                    domEl.releasePointerCapture(e.pointerId);
                } catch {}
                domEl.style.cursor = 'grab';
                controls.enabled = isActiveRef.current && !isSnipLockedRef.current;
                placementCtrlRef.current?.setActiveGuides([]);
                if (finished.hasMoved && finished.lastMoves.length > 0) {
                    const beforeMoves = finished.lastMoves
                        .map((m) => finished.initialBoardPoses.get(m.reference))
                        .filter((m): m is Pcb3dFootprintMove => Boolean(m));
                    placementCtrlRef.current?.recordPlacementHistory(beforeMoves, finished.lastMoves);
                    placementCtrlRef.current?.applyMovesLiveAndCommit(finished.lastMoves, true);
                    pointerDownInfo = null;
                    return;
                }
                clearLiveDragFootprintProxies(dynamicPartGroupsRef.current, {
                    refs: finished.movingSet,
                    onlyIfAtInitPose: placementCtrlRef.current?.poseMapRef.current,
                });
                if (finished.selectedOnDown) {
                    pointerDownInfo = null;
                    return;
                }
            }

            dragWiggleTrack = null;
            const down = pointerDownInfo;
            pointerDownInfo = null;
            if (!down || down.button !== 0 || e.button !== 0 || e.detail > 1) return;
            if (!isActiveRef.current || isSnipLockedRef.current) return;
            if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;

            const compRes = pickAtClient(e.clientX, e.clientY);
            const traceRes = pickTraceAtClient(e.clientX, e.clientY);
            const preferTrace =
                Boolean(traceRes) &&
                (!compRes || traceRes!.hit.distance <= compRes.hit.distance + 0.00025);

            if (preferTrace && traceRes) {
                skipNextCameraFocusRef.current = true;
                lastHoveredRefKey = null;
                lastHoveredNetKey = null;
                clearHoverHighlightGroup();
                setHoveredNet(null);
                placementCtrlRef.current?.handleClearMultiSelection();
                selectRefRef.current(null);
                selectNetRef.current(traceRes.hit.netName);
                const isTopOrFlatView =
                    activePresetRef.current === 'top' ||
                    activePresetRef.current === 'bottom' ||
                    (placementCtrlRef.current?.lockSideRef.current ?? 'free') !== 'free';
                if (isTopOrFlatView) {
                    triggerIsoAssistBlinkRef.current(true);
                }
                const st = useEcadStore.getState();
                if (st.isInspectorOpen && st.inspectorTab !== 'nets') {
                    st.setInspectorTab('nets');
                }
                return;
            }

            if (compRes) {
                const label = resolvePcb3dComponentLabel(
                    compRes.hit.reference,
                    compRes.hit.side,
                    netlistRef.current?.components,
                    projectRef.current?.pcb_footprints
                );
                skipNextCameraFocusRef.current = true;
                lastHoveredRefKey = null;
                lastHoveredNetKey = null;
                clearHoverHighlightGroup();
                placementCtrlRef.current?.handleToggleMultiSelectRef(label.reference, e.shiftKey);
            } else if (
                selectedRefRef.current ||
                selectedNetRef.current ||
                (placementCtrlRef.current?.effectiveSelectedRefsRef.current.length ?? 0) > 0
            ) {
                skipNextCameraFocusRef.current = true;
                placementCtrlRef.current?.handleClearMultiSelection();
                selectRefRef.current(null);
                selectNetRef.current(null);
            } else if (isEditModeRef.current) {
                skipNextCameraFocusRef.current = true;
                exitEditModeRef.current?.();
            }
        };

        const onPointerLeave = () => {
            dragWiggleTrack = null;
            if (!activePartDrag) {
                pointerDownInfo = null;
                clearHoverState();
            }
        };

        domEl.addEventListener('pointerdown', onPointerDown);
        domEl.addEventListener('pointermove', onPointerMove);
        domEl.addEventListener('pointerup', onPointerUp);
        domEl.addEventListener('pointerleave', onPointerLeave);

        let lastObservedW = host.clientWidth;
        let lastObservedH = host.clientHeight;
        const resizeObserver = new ResizeObserver(() => {
            if (!host || disposed) return;
            const w = host.clientWidth;
            const h = host.clientHeight;
            if (w <= 0 || h <= 0) return;
            if (w === lastObservedW && h === lastObservedH) return;
            lastObservedW = w;
            lastObservedH = h;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h, false);
            if (boundsRef.current) {
                syncDynamicPcbClipPlanes(camera, controls.target, boundsRef.current.radius);
            }
            if (compare3dOpenRef.current) {
                applySharedVpTo3dRef.current?.(false);
            }
            if (!contextLost && isActiveRef.current) {
                renderer.render(scene, camera);
            } else {
                requestRender(false);
            }
        });
        resizeObserver.observe(host);

        const handlePrepareCapture = (ev: Event) => {
            if (disposed) return;
            const detail = (ev as CustomEvent)?.detail;
            const captureForThisTab =
                detail?.tab === 'pcb_3d' ||
                (!detail?.tab && isActiveRef.current) ||
                Boolean(detail?.force && detail?.tab === 'pcb_3d');
            if (!isActiveRef.current && !captureForThisTab) return;

            const w = host.clientWidth;
            const h = host.clientHeight;
            if (w > 0 && h > 0) {
                camera.aspect = w / h;
                camera.updateProjectionMatrix();
                renderer.setSize(w, h, false);
            }
            // Snap any active transition cleanly before pixel capture
            const tr = transitionRef.current;
            if (tr && tr.active) {
                transitionRef.current = null;
                controls.target.copy(tr.endTarget);
                camera.position.copy(tr.endPos);
                camera.lookAt(controls.target);
            }
            applyDprIfNeeded(dprConfigRef.current.settledDpr);
            controls.update();
            if (gridRef.current && boundsRef.current) {
                gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */
            }
            syncPcb3dBoardGridOverlay(boardGridRef.current, {
                showGrid: !liveOverlayBoundsRef.current && (placementCtrlRef.current?.showGrid ?? true),
                gridStepMm: placementCtrlRef.current?.gridStepMm ?? 0.1,
                lockSide: placementCtrlRef.current?.lockSide ?? 'free',
                cameraY: camera.position.y,
            });
            renderer.render(scene, camera);
        };
        window.addEventListener('ecad-prepare-capture', handlePrepareCapture);

        return () => {
            disposed = true;
            requestRenderRef.current = null;
            clearHoverStateRef.current = null;
            transitionRef.current = null;
            if (rafId) cancelAnimationFrame(rafId);
            if (hoverRafId) cancelAnimationFrame(hoverRafId);
            if (settleTimer) clearTimeout(settleTimer);
            window.removeEventListener('ecad-prepare-capture', handlePrepareCapture);
            resizeObserver.disconnect();
            detachNavigation();
            domEl.removeEventListener('pointerdown', onPointerDown);
            domEl.removeEventListener('pointermove', onPointerMove);
            domEl.removeEventListener('pointerup', onPointerUp);
            domEl.removeEventListener('pointerleave', onPointerLeave);
            domEl.removeEventListener('webglcontextlost', handleWebGlContextLost, false);
            domEl.removeEventListener('webglcontextrestored', handleWebGlContextRestored, false);
            if (partDragRafId) cancelAnimationFrame(partDragRafId);
            window.removeEventListener('blur', handleWindowDragReset);
            window.removeEventListener('pointercancel', handleWindowDragReset);
            controls.removeEventListener('start', handleControlStart);
            controls.removeEventListener('change', handleControlChange);
            controls.removeEventListener('end', handleControlEnd);
            clearHoverHighlightGroup();
            clearHighlightGroup();
            choreoSessionRef.current?.dispose();
            choreoSessionRef.current = null;
            livePlacementAnimRef.current?.dispose();
            livePlacementAnimRef.current = null;
            powerThermalOverlayRef.current?.dispose();
            powerThermalOverlayRef.current = null;

            if (lastLoadedPathRef.current) {
                savePcb3dCameraState(lastLoadedPathRef.current, {
                    position: [camera.position.x, camera.position.y, camera.position.z],
                    target: [controls.target.x, controls.target.y, controls.target.z],
                    zoom: camera.zoom,
                });
            }

            const capturedBatchedRoot = batchedRootRef.current;
            const capturedGrid = gridRef.current;
            const capturedLighting = lightingRigRef.current;
            const capturedSubBox = substrateBoxRef.current;
            const capturedCompBoxes = componentBoxesRef.current;
            const capturedCompGeos = componentHighlightGeosRef.current;
            const capturedCompSides = componentSidesRef.current;
            const capturedBoardToWorld = boardToWorldRef.current;
            const capturedDynamicPartGroups = dynamicPartGroupsRef.current;
            const capturedGlbKey = loadedGlbKeyRef.current;

            const disposeStage = () => {
                controls.dispose();
                for (const g of capturedCompGeos.values()) {
                    try { g.dispose(); } catch {}
                }
                capturedCompGeos.clear();
                if (capturedBatchedRoot) {
                    scene.remove(capturedBatchedRoot);
                    disposeObject3D(capturedBatchedRoot);
                }
                if (capturedGrid) {
                    scene.remove(capturedGrid);
                    capturedGrid.geometry.dispose();
                    (capturedGrid.material as THREE.Material).dispose();
                }
                if (capturedLighting?.envTarget) {
                    capturedLighting.envTarget.dispose();
                }
                renderer.dispose();
                try {
                    renderer.forceContextLoss();
                } catch {}
            };

            if (renderer.domElement.parentNode === host) {
                host.removeChild(renderer.domElement);
            }

            if (contextLost) {
                disposeStage();
            } else {
                controls.enabled = false;
                parkPcb3dStage({
                    key: stageKey,
                    renderer,
                    scene,
                    camera,
                    controls,
                    lightingRig: capturedLighting,
                    batchedRoot: capturedBatchedRoot,
                    grid: capturedGrid,
                    substrateBox: capturedSubBox,
                    componentBoxes: capturedCompBoxes,
                    componentHighlightGeometries: capturedCompGeos,
                    componentSides: capturedCompSides,
                    boardToWorld: capturedBoardToWorld,
                    dynamicPartGroups: capturedDynamicPartGroups,
                    loadedGlbKey: capturedGlbKey,
                    disposeStage,
                });
            }

            batchedRootRef.current = null;
            gridRef.current = null;
            boardGridRef.current = null;
            lightingRigRef.current = null;
            substrateBoxRef.current = null;
            componentBoxesRef.current = new Map();
            componentHighlightGeosRef.current = new Map();
            componentSidesRef.current = new Map();
            sceneRef.current = null;
            rendererRef.current = null;
            cameraRef.current = null;
            controlsRef.current = null;
        };
    }, [clearHighlightGroup, clearHoverHighlightGroup, zoomByFactor]);

    useEffect(() => {
        const handleCapture = (e: Event) => {
            const renderer = rendererRef.current;
            const scene = sceneRef.current;
            const camera = cameraRef.current;
            if (!renderer || !scene || !camera) return;
            renderer.render(scene, camera);
            const dataUrl = renderer.domElement.toDataURL('image/png');
            (e as CustomEvent)?.detail?.resolve?.(dataUrl);
        };
        const handlePrepareCapture = () => {
            const renderer = rendererRef.current;
            const scene = sceneRef.current;
            const camera = cameraRef.current;
            if (renderer && scene && camera) renderer.render(scene, camera);
        };
        window.addEventListener('arc-ecad-capture-3d-view', handleCapture);
        window.addEventListener('ecad-prepare-capture', handlePrepareCapture);
        return () => {
            window.removeEventListener('arc-ecad-capture-3d-view', handleCapture);
            window.removeEventListener('ecad-prepare-capture', handlePrepareCapture);
        };
    }, []);

    useEffect(() => {
        if (controlsRef.current) {
            if (compare3dOpen || placementCtrl.lockSide !== 'free') {
                controlsRef.current.enableRotate = false;
                controlsRef.current.mouseButtons.LEFT = THREE.MOUSE.PAN;
                controlsRef.current.mouseButtons.RIGHT = THREE.MOUSE.PAN;
                controlsRef.current.touches.ONE = THREE.TOUCH.PAN;
            } else {
                controlsRef.current.enableRotate = true;
                applyCad3dNavMode(controlsRef.current, navMode);
            }
        }
    }, [navMode, placementCtrl.lockSide, compare3dOpen]);

    useEffect(() => {
        if (controlsRef.current) {
            controlsRef.current.enabled = isActive && !isSnipLocked;
        }
        if (isSnipLocked || !isActive || !pcb3dShowParts) {
            if (isSnipLocked) transitionRef.current = null;
            clearHoverStateRef.current?.();
        }
    }, [isActive, isSnipLocked, pcb3dShowParts]);



    useEffect(() => {
        const readTelemetry = (): EcadCameraTelemetry => {
            const cam = cameraRef.current;
            const ctrl = controlsRef.current;
            if (!cam || !ctrl) {
                return { tab: 'pcb_3d', focused_ref: selectedRefRef.current };
            }
            const diff: [number, number, number] = [
                cam.position.x - ctrl.target.x,
                cam.position.y - ctrl.target.y,
                cam.position.z - ctrl.target.z,
            ];
            const dist = Math.hypot(diff[0], diff[1], diff[2]);
            const angles = directionToAngles(diff);
            const len = Math.max(dist, 1e-8);
            return {
                tab: 'pcb_3d',
                azimuth_deg: angles.azimuth_deg,
                elevation_deg: angles.elevation_deg,
                view_axis: roundTuple3([diff[0] / len, diff[1] / len, diff[2] / len]),
                camera_pos: roundTuple3([cam.position.x, cam.position.y, cam.position.z], 5),
                target_pos: roundTuple3([ctrl.target.x, ctrl.target.y, ctrl.target.z], 5),
                distance: Math.round(dist * 10000) / 10000,
                focused_ref: selectedRefRef.current,
            };
        };

        registerEcadViewerController('pcb_3d', {
            isReady: () => {
                const st = useEcadStore.getState();
                const expectedKey = expectedGlbKeyRef.current;
                return (
                    !st.isRendering &&
                    !isLoadingModelRef.current &&
                    Boolean(batchedRootRef.current && boundsRef.current && cameraRef.current && controlsRef.current) &&
                    (!expectedKey || loadedGlbKeyRef.current === expectedKey)
                );
            },
            getTelemetry: readTelemetry,
            flushRender: () => {
                syncBoardVisualModesRef.current?.();
                const host = mountRef.current;
                const cam = cameraRef.current;
                const ctrl = controlsRef.current;
                const renderer = rendererRef.current;
                const scene = sceneRef.current;
                if (!host || !cam || !ctrl || !renderer || !scene) return;
                if (host.clientWidth > 0 && host.clientHeight > 0) {
                    cam.aspect = host.clientWidth / host.clientHeight;
                    cam.updateProjectionMatrix();
                    renderer.setSize(host.clientWidth, host.clientHeight, false);
                    if (gridRef.current && boundsRef.current) {
                        gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */
                    }
                    syncPcb3dBoardGridOverlay(boardGridRef.current, {
                        showGrid: !liveOverlayBoundsRef.current && (placementCtrlRef.current?.showGrid ?? true),
                        gridStepMm: placementCtrlRef.current?.gridStepMm ?? 0.1,
                        lockSide: placementCtrlRef.current?.lockSide ?? 'free',
                        cameraY: cam.position.y,
                    });
                    renderer.render(scene, cam);
                    if (compare3dOpenRef.current) {
                        compareRightHooksRef.current?.paintNow?.();
                    }
                }
            },
            applyCamera: async (cmd: EcadCameraCommand) => {
                syncBoardVisualModesRef.current?.();
                const cam = cameraRef.current;
                const ctrl = controlsRef.current;
                const b = boundsRef.current;
                if (!cam || !ctrl || !b) return readTelemetry();

                const refKey = cmd.ref ? cmd.ref.trim().toUpperCase() : null;

                if (cmd.compare_mode === 'off' && compare3dOpenRef.current) {
                    exitCompare3dRef.current?.();
                    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                }

                const wantsCompare3d =
                    cmd.compare_mode === '3d_pcb' ||
                    (compare3dOpenRef.current && cmd.compare_mode !== 'off' && !cmd.preset && typeof cmd.azimuth_deg !== 'number' && typeof cmd.elevation_deg !== 'number');

                if (wantsCompare3d) {
                    const wantedLayerRaw = (cmd.right_layer || cmd.left_layer || '').trim();
                    if (!compare3dOpenRef.current) {
                        enterCompare3dRef.current?.();
                    }
                    const waitDeadline = performance.now() + 4200;
                    while (performance.now() < waitDeadline) {
                        const cl = compareLayersDataRef.current;
                        const host = mountRef.current;
                        if (
                            compare3dOpenRef.current &&
                            cl.viewBox &&
                            cl.layers.length > 0 &&
                            host &&
                            host.clientWidth > 32 &&
                            host.clientHeight > 32 &&
                            compareRightHooksRef.current
                        ) {
                            break;
                        }
                        await new Promise((r) => setTimeout(r, 35));
                    }
                    const cl = compareLayersDataRef.current;
                    let resolvedRight = compareLayerNameRef.current || 'F.Cu';
                    if (wantedLayerRaw && cl.layers.length > 0) {
                        const low = wantedLayerRaw.toLowerCase();
                        const aliases: Record<string, string> = {
                            'f.silks': 'f.silkscreen', 'f.silkscreen': 'f.silks',
                            'b.silks': 'b.silkscreen', 'b.silkscreen': 'b.silks',
                            'f.crtyd': 'f.courtyard', 'f.courtyard': 'f.crtyd',
                            'b.crtyd': 'b.courtyard', 'b.courtyard': 'b.crtyd',
                        };
                        const hit = cl.layers.find((l) => l.name.toLowerCase() === low || l.name.toLowerCase() === aliases[low]);
                        if (hit) {
                            resolvedRight = hit.name;
                            if (compareLayerNameRef.current !== hit.name) {
                                setCompareLayerName(hit.name);
                                compareLayerNameRef.current = hit.name;
                                await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                            }
                        }
                    }

                    const host = mountRef.current;
                    const vb = cl.viewBox;
                    if (vb && host && host.clientWidth > 0 && host.clientHeight > 0) {
                        const pw = host.clientWidth;
                        const ph = host.clientHeight;
                        const b2s = cl.boardToSvg;
                        const mmToSvg = b2s ? Math.max(Math.abs(b2s.scale), 1e-4) : 1;
                        const fitScale = Math.min(pw / Math.max(vb.width, 1), ph / Math.max(vb.height, 1)) * 0.9;
                        const surr = Math.max(0.45, Math.min(4, Number(cmd.surroundings) || 1));
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));

                        const mapBoardMmToSvg = (xm: number, ym: number): { x: number; y: number } | null => {
                            if (b2s) {
                                return { x: xm * b2s.scale + b2s.offsetX, y: ym * b2s.scale + b2s.offsetY };
                            }
                            const bb = projectRef.current?.pcb_board_bounds;
                            if (bb && bb.max_x > bb.min_x && bb.max_y > bb.min_y) {
                                const u = (xm - bb.min_x) / (bb.max_x - bb.min_x);
                                const v = (ym - bb.min_y) / (bb.max_y - bb.min_y);
                                return { x: vb.minX + u * vb.width, y: vb.minY + v * vb.height };
                            }
                            return null;
                        };

                        let framedPosMm: [number, number] | null = null;
                        if (refKey) {
                            const compBox = cl.compBoxes.get(refKey);
                            const fpMeta = (projectRef.current?.pcb_footprints || []).find(
                                (fp) => fp.reference.trim().toUpperCase() === refKey
                            );
                            if (fpMeta) framedPosMm = [Math.round(fpMeta.x * 100) / 100, Math.round(fpMeta.y * 100) / 100];
                            if (compBox) {
                                const compWmm = compBox.width / mmToSvg;
                                const compHmm = compBox.height / mmToSvg;
                                const padMm =
                                    (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0
                                        ? cmd.offset_mm
                                        : Math.max(3.5, 0.55 * Math.max(compWmm, compHmm))) * surr;
                                const frameW = Math.max(compBox.width + 2 * padMm * mmToSvg, vb.width * 0.04);
                                const frameH = Math.max(compBox.height + 2 * padMm * mmToSvg, vb.height * 0.04);
                                const desiredScale = Math.min(pw / frameW, ph / frameH) * zoomMult;
                                const clampedScale = Math.max(fitScale * 0.75, Math.min(fitScale * 26, desiredScale));
                                compareSharedVpRef.current = {
                                    cx: compBox.cx,
                                    cy: compBox.cy,
                                    scale: clampedScale,
                                    fittedScale: fitScale,
                                    initialized: true,
                                };
                            } else if (fpMeta) {
                                const pt = mapBoardMmToSvg(fpMeta.x, fpMeta.y);
                                if (pt) {
                                    const radiusMm = (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0 ? cmd.offset_mm : 6) * surr;
                                    const frameSpan = Math.max(2 * radiusMm * mmToSvg, vb.width * 0.06);
                                    const clampedScale = Math.max(fitScale * 0.75, Math.min(fitScale * 26, (Math.min(pw, ph) / frameSpan) * zoomMult));
                                    compareSharedVpRef.current = {
                                        cx: pt.x,
                                        cy: pt.y,
                                        scale: clampedScale,
                                        fittedScale: fitScale,
                                        initialized: true,
                                    };
                                }
                            }
                        } else if (Array.isArray(cmd.position_mm) && cmd.position_mm.length === 2) {
                            const [xm, ym] = cmd.position_mm;
                            framedPosMm = [xm, ym];
                            const pt = mapBoardMmToSvg(xm, ym);
                            if (pt) {
                                const radiusMm = (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0 ? cmd.offset_mm : 6) * surr;
                                const frameSpan = Math.max(2 * radiusMm * mmToSvg, vb.width * 0.05);
                                const clampedScale = Math.max(fitScale * 0.75, Math.min(fitScale * 26, (Math.min(pw, ph) / frameSpan) * zoomMult));
                                compareSharedVpRef.current = {
                                    cx: pt.x,
                                    cy: pt.y,
                                    scale: clampedScale,
                                    fittedScale: fitScale,
                                    initialized: true,
                                };
                            }
                        } else if (cmd.fit || !compareSharedVpRef.current.initialized) {
                            fitSharedViewportToBoard(compareSharedVpRef.current, vb, pw, ph);
                            if (typeof cmd.zoom === 'number' && cmd.zoom > 0) {
                                compareSharedVpRef.current.scale = Math.max(
                                    fitScale * 0.4,
                                    Math.min(fitScale * 26, compareSharedVpRef.current.scale * zoomMult)
                                );
                            }
                        } else if (typeof cmd.zoom === 'number' && cmd.zoom > 0) {
                            compareSharedVpRef.current.scale = Math.max(
                                fitScale * 0.4,
                                Math.min(fitScale * 26, compareSharedVpRef.current.scale * zoomMult)
                            );
                        }

                        if (Array.isArray(cmd.pan_mm) && cmd.pan_mm.length === 2 && compareSharedVpRef.current.initialized) {
                            const sX = b2s ? b2s.scale : 1;
                            const sY = b2s ? b2s.scale : 1;
                            compareSharedVpRef.current.cx += cmd.pan_mm[0] * sX;
                            compareSharedVpRef.current.cy += cmd.pan_mm[1] * sY;
                        }

                        if (rendererRef.current && sceneRef.current) {
                            cam.aspect = pw / ph;
                            cam.updateProjectionMatrix();
                            rendererRef.current.setSize(pw, ph, false);
                        }
                        applySharedVpTo3dRef.current?.(false);
                        if (rendererRef.current && sceneRef.current) {
                            rendererRef.current.render(sceneRef.current, cam);
                        }
                        compareRightHooksRef.current?.paintNow?.();
                        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                        if (rendererRef.current && sceneRef.current) {
                            rendererRef.current.render(sceneRef.current, cam);
                        }
                        compareRightHooksRef.current?.paintNow?.();

                        const vpNow = compareSharedVpRef.current;
                        return {
                            tab: 'pcb_3d',
                            preset: 'top',
                            compare_mode: '3d_pcb',
                            left_pane: '3D Top View',
                            right_pane: resolvedRight,
                            focused_ref: refKey || selectedRefRef.current,
                            position_mm: framedPosMm,
                            zoom_pct: Math.round((vpNow.scale / Math.max(vpNow.fittedScale, 1e-6)) * 100),
                            azimuth_deg: 90,
                            elevation_deg: 90,
                        };
                    }
                }

                let partCenter: [number, number, number] | undefined;
                let partSize: [number, number, number] | undefined;
                let partSide: 'top' | 'bottom' | undefined;

                if (refKey) {
                    const box = componentBoxesRef.current.get(refKey);
                    if (box && !box.isEmpty()) {
                        const c = box.getCenter(new THREE.Vector3());
                        const s = box.getSize(new THREE.Vector3());
                        partCenter = [c.x, c.y, c.z];
                        partSize = [s.x, s.y, s.z];
                        partSide = componentSidesRef.current.get(refKey) || (c.y < b.substrateMidY ? 'bottom' : 'top');
                    }
                } else if (Array.isArray(cmd.position_mm) && cmd.position_mm.length === 2) {
                    const b2w = boardToWorldRef.current;
                    if (b2w) {
                        const wx = cmd.position_mm[0] * b2w.scaleX + b2w.offsetX;
                        const wz = cmd.position_mm[1] * b2w.scaleZ + b2w.offsetZ;
                        const radiusWorld = Math.max(2, Number(cmd.offset_mm) || 6) * Math.max(Math.abs(b2w.scaleX), 1e-4);
                        partCenter = [wx, b.substrateMidY, wz];
                        partSize = [radiusWorld * 2, Math.max(0.004, radiusWorld * 0.4), radiusWorld * 2];
                        partSide = 'top';
                    }
                }

                let effectiveCmd = cmd;
                if (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0 && partSize && !cmd.surroundings) {
                    const b2w = boardToWorldRef.current;
                    const mmScale = b2w ? Math.max(Math.abs(b2w.scaleX), 1e-4) : 0.001;
                    const maxDimMm = Math.max(partSize[0], partSize[2]) / mmScale;
                    const derivedSurr = Math.max(0.6, Math.min(4, (maxDimMm + 2 * cmd.offset_mm) / Math.max(maxDimMm, 1)));
                    effectiveCmd = { ...cmd, surroundings: derivedSurr };
                }

                const pose = computeCameraPoseFromCommand({
                    cmd: effectiveCmd,
                    currentTarget: [ctrl.target.x, ctrl.target.y, ctrl.target.z],
                    currentPosition: [cam.position.x, cam.position.y, cam.position.z],
                    boardCenter: [b.center.x, b.center.y, b.center.z],
                    boardRadius: b.radius,
                    partBoxCenter: partCenter,
                    partBoxSize: partSize,
                    partSide,
                    fovDeg: cam.fov,
                });

                if (Array.isArray(cmd.pan_mm) && cmd.pan_mm.length === 2) {
                    const b2w = boardToWorldRef.current;
                    const dxW = cmd.pan_mm[0] * (b2w ? b2w.scaleX : 0.001);
                    const dzW = cmd.pan_mm[1] * (b2w ? b2w.scaleZ : 0.001);
                    pose.target[0] += dxW;
                    pose.target[2] += dzW;
                    pose.position[0] += dxW;
                    pose.position[2] += dzW;
                }

                if (cmd.up) {
                    cam.up.set(pose.up[0], pose.up[1], pose.up[2]);
                } else {
                    cam.up.set(0, 1, 0);
                }

                const p = cmd.preset ? String(cmd.preset).toLowerCase() : null;
                if (p === 'iso' || p === 'top' || p === 'bottom') {
                    setActivePreset(p);
                    updateViewportMeta({ pcb3dPreset: p });
                } else {
                    setActivePreset(null);
                    updateViewportMeta({ pcb3dPreset: 'custom' });
                }

                skipNextCameraFocusRef.current = true;
                const animMs = cmd.animate === false ? 0 : 260;
                animateCameraTo(
                    new THREE.Vector3(...pose.target),
                    new THREE.Vector3(...pose.position),
                    animMs
                );

                if (animMs > 0 && transitionRef.current) {
                    const deadline = performance.now() + animMs + 60;
                    await new Promise<void>((resolve) => {
                        const waitStep = () => {
                            if (!transitionRef.current || performance.now() >= deadline) {
                                resolve();
                                return;
                            }
                            requestAnimationFrame(waitStep);
                        };
                        requestAnimationFrame(waitStep);
                    });
                }

                if (rendererRef.current && sceneRef.current && mountRef.current) {
                    const cw = mountRef.current.clientWidth;
                    const ch = mountRef.current.clientHeight;
                    if (cw > 0 && ch > 0) {
                        const nextAspect = cw / ch;
                        if (Math.abs(cam.aspect - nextAspect) > 1e-4) {
                            cam.aspect = nextAspect;
                            cam.updateProjectionMatrix();
                        }
                        const dpr = rendererRef.current.getPixelRatio();
                        const expW = Math.round(cw * dpr);
                        const expH = Math.round(ch * dpr);
                        if (rendererRef.current.domElement.width !== expW || rendererRef.current.domElement.height !== expH) {
                            rendererRef.current.setSize(cw, ch, false);
                        }
                        rendererRef.current.render(sceneRef.current, cam);
                    }
                }

                return {
                    tab: 'pcb_3d',
                    azimuth_deg: pose.azimuth_deg,
                    elevation_deg: pose.elevation_deg,
                    view_axis: pose.view_axis,
                    camera_pos: roundTuple3(pose.position, 5),
                    target_pos: roundTuple3(pose.target, 5),
                    distance: pose.distance,
                    preset: cmd.preset ? String(cmd.preset) : undefined,
                    zoom: cmd.zoom,
                    focused_ref: refKey || selectedRefRef.current,
                };
            },
        });
        return () => registerEcadViewerController('pcb_3d', null);
    }, [animateCameraTo, updateViewportMeta]);

    // Wake 3D render loop when 3D placement or trace routing choreography starts (never hijack user camera or navMode)
    useEffect(() => {
        const hasPlacement = Boolean(pcbPlacement && pcbPlacement.active);
        const hasRouting = Boolean(pcbRouting && pcbRouting.active);
        if ((!hasPlacement && !hasRouting) || !isActive || isSnipLocked) return;
        requestRenderRef.current?.(true);
    }, [pcbPlacement?.id, pcbPlacement?.active, pcbRouting?.id, pcbRouting?.active, isActive, isSnipLocked]);

    // 2. Hot-swap 3D PCB GLB model in-place without destroying the WebGLRenderer or resetting camera angle on updates
    useEffect(() => {
        const scene = sceneRef.current;
        const renderer = rendererRef.current;
        const camera = cameraRef.current;
        if (!pcb3dGlbPath) {
            if (scene && batchedRootRef.current) {
                scene.remove(batchedRootRef.current);
                disposeObject3D(batchedRootRef.current);
                batchedRootRef.current = null;
            }
            if (scene && gridRef.current) {
                scene.remove(gridRef.current);
                gridRef.current.geometry.dispose();
                (gridRef.current.material as THREE.Material).dispose();
                gridRef.current = null;
            }
            if (scene && boardGridRef.current) {
                scene.remove(boardGridRef.current.group);
                boardGridRef.current.dispose();
                boardGridRef.current = null;
            }
            for (const g of componentHighlightGeosRef.current.values()) {
                g.dispose();
            }
            componentHighlightGeosRef.current.clear();
            componentBoxesRef.current.clear();
            componentSidesRef.current.clear();
            substrateBoxRef.current = null;
            boundsRef.current = null;
            boardToWorldRef.current = null;
            dynamicPartGroupsRef.current.clear();
            lastLoadedPathRef.current = null;
            loadedGlbKeyRef.current = null;
            clearHighlightGroup();
            clearHoverHighlightGroup();
            setModelReadyToken(0);
            setLoadError(null);
            setIsLoadingModel(false);
            requestRenderRef.current?.(false);
            return;
        }
        if (!scene || !renderer || !camera) return;

        const targetGlbKey = `${pcb3dGlbPath}::${pcb3dRevision || '0'}::s2`;
        if (loadedGlbKeyRef.current === targetGlbKey && batchedRootRef.current) {
            if (!boundsRef.current) {
                const box = new THREE.Box3().setFromObject(batchedRootRef.current);
                const center = box.getCenter(new THREE.Vector3());
                const sphere = box.getBoundingSphere(new THREE.Sphere());
                const substrateMidY = substrateBoxRef.current
                    ? (substrateBoxRef.current.min.y + substrateBoxRef.current.max.y) * 0.5
                    : center.y;
                boundsRef.current = { center, radius: sphere.radius || 0.05, substrateMidY };
            }
            setLoadError(null);
            useEcadChoreographyStore.getState().reanchorStartTimes('pcb');
            setIsLoadingModel(false);
            setModelReadyToken((v) => v + 1);
            requestRenderRef.current?.(false);
            return;
        }

        let cancelled = false;
        setLoadError(null);
        setIsLoadingModel(true);

        const loader = new GLTFLoader();
        const onGltfLoaded = (gltf: any) => {
            if (cancelled) {
                disposeObject3D(gltf.scene);
                return;
            }

            const st = useEcadStore.getState();
            const knownRefs = (st.netlist?.components || []).map((c) => c.reference);
            const pcbFootprints = st.project?.pcb_footprints || [];

            const dynamicRefs = new Set<string>([
                ...knownRefs.map((r) => r.trim().toUpperCase()),
                ...pcbFootprints.map((fp) => fp.reference.trim().toUpperCase()),
                ...useEcadChoreographyStore.getState().getActiveDynamic3dRefs(),
            ]);
            const batched = batchStaticPcbMeshes(gltf.scene, {
                knownRefs,
                pcbFootprints,
                dynamicRefs,
                pcbBoardBounds: st.project?.pcb_board_bounds,
            });

            const nativeDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
            let isIntegratedGpu = false;
            try {
                const glCtx = renderer.getContext();
                const dbg = glCtx?.getExtension('WEBGL_debug_renderer_info');
                const gpuName = String(dbg ? glCtx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : glCtx?.getParameter(glCtx.RENDERER) || '');
                isIntegratedGpu = /intel|iris|uhd|hd graphics|vega|radeon.*graphics|mali|adreno|swiftshader|llvmpipe|basic render/i.test(gpuName);
            } catch {}
            if (isSoftwareGl) {
                dprConfigRef.current = { interactiveDpr: 0.75, settledDpr: 0.95 };
            } else if (isIntegratedGpu) {
                // Keep a single stable DPR on laptop integrated GPUs (e.g. Intel Iris Xe) to avoid
                // 150ms+ mid-drag MSAA swapchain reallocations and 3x fragment over-shading.
                const stableDpr = Math.min(nativeDpr, batched.totalTriangles > 120_000 ? 1.0 : 1.15);
                dprConfigRef.current = { interactiveDpr: stableDpr, settledDpr: stableDpr };
            } else if (batched.totalTriangles > 220_000) {
                dprConfigRef.current = {
                    interactiveDpr: Math.min(nativeDpr, 0.95),
                    settledDpr: Math.min(nativeDpr, 1.25),
                };
            } else {
                dprConfigRef.current = {
                    interactiveDpr: Math.min(nativeDpr, 1.1),
                    settledDpr: Math.min(nativeDpr, 1.5),
                };
            }
            renderer.setPixelRatio(dprConfigRef.current.settledDpr);
            const hostNow = mountRef.current;
            if (hostNow && hostNow.clientWidth > 0 && hostNow.clientHeight > 0) {
                renderer.setSize(hostNow.clientWidth, hostNow.clientHeight, false);
            }

            for (const g of componentHighlightGeosRef.current.values()) {
                g.dispose();
            }
            componentHighlightGeosRef.current.clear();

            if (batchedRootRef.current) {
                scene.remove(batchedRootRef.current);
                disposeObject3D(batchedRootRef.current);
            }

            batchedRootRef.current = batched.group;
            substrateBoxRef.current = batched.substrateBox.isEmpty() ? null : batched.substrateBox.clone();
            componentBoxesRef.current = batched.componentBoxes;
            componentHighlightGeosRef.current = batched.componentHighlightGeometries;
            componentSidesRef.current = batched.componentSides;
            boardToWorldRef.current = batched.boardToWorld;
            dynamicPartGroupsRef.current = batched.dynamicPartGroups;
            choreoSessionRef.current?.attachToScene(scene);
            scene.add(batched.group);

            if (!isSoftwareGl) {
                try {
                    renderer.compile(scene, camera);
                } catch {}
            }

            const box = new THREE.Box3().setFromObject(batched.group);
            const center = box.getCenter(new THREE.Vector3());
            const sphere = box.getBoundingSphere(new THREE.Sphere());
            const substrateMidY = batched.substrateBox.isEmpty()
                ? center.y
                : (batched.substrateBox.min.y + batched.substrateBox.max.y) * 0.5;
            const prevBounds = boundsRef.current;
            boundsRef.current = { center, radius: sphere.radius || 0.05, substrateMidY };
            fitPcb3dStudioShadows(
                lightingRigRef.current,
                batched.group,
                center,
                sphere.radius || 0.05,
                isSoftwareGl
            );

            // Studio Ground Grid (matches Product 3D Viewer)
            if (gridRef.current) {
                scene.remove(gridRef.current);
                gridRef.current.geometry.dispose();
                (gridRef.current.material as THREE.Material).dispose();
                gridRef.current = null;
            }
            const r = sphere.radius || 0.05;
            const gridSize = Math.max(r * 5, 0.4);
            const grid = new THREE.GridHelper(gridSize, 24, 0x475569, 0x242d3d);
            grid.position.set(center.x, box.min.y - Math.max(r * 0.05, 0.002), center.z);
            grid.raycast = () => {};
            grid.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */
            scene.add(grid);
            gridRef.current = grid;

            // In-PCB Board-Surface CAD Grid (renders exact selected gridStepMm e.g. 0.1 mm on Top/Bottom PCB surface)
            if (boardGridRef.current) {
                scene.remove(boardGridRef.current.group);
                boardGridRef.current.dispose();
                boardGridRef.current = null;
            }
            const gridBoundsBox = !batched.substrateBox.isEmpty() ? batched.substrateBox : box;
            const boardGrid = createPcb3dBoardGridOverlay(
                gridBoundsBox,
                batched.boardToWorld || null,
                placementCtrlRef.current?.gridStepMm ?? 0.1
            );
            syncPcb3dBoardGridOverlay(boardGrid, {
                showGrid: !liveOverlayBoundsRef.current && (placementCtrlRef.current?.showGrid ?? true),
                gridStepMm: placementCtrlRef.current?.gridStepMm ?? 0.1,
                lockSide: placementCtrlRef.current?.lockSide ?? 'free',
                cameraY: camera.position.y,
            });
            scene.add(boardGrid.group);
            boardGridRef.current = boardGrid;

            const isSameBoardUpdate =
                lastLoadedPathRef.current === pcb3dGlbPath &&
                prevBounds !== null;

            lastLoadedPathRef.current = pcb3dGlbPath;
            loadedGlbKeyRef.current = targetGlbKey;
            // Seamlessly hand off from the live 3D build overlay to the final baked GLB on the exact
            // frame the new GLB mounts so the viewer never snaps back to the pre-layout board.
            const curEcadSt = useEcadStore.getState();
            if (curEcadSt.liveBuildSnapshot && (!curEcadSt.autoLayoutProgress || curEcadSt.autoLayoutProgress.stage >= 8)) {
                useEcadStore.setState({ liveBuildSnapshot: null });
            }

            if (controlsRef.current) {
                const bRadius = sphere.radius || 0.05;
                controlsRef.current.minDistance = Math.max(bRadius * 0.002, 0.00015);
                controlsRef.current.maxDistance = Math.max(bRadius * 40, 25);
                controlsRef.current.minPolarAngle = 0;
                controlsRef.current.maxPolarAngle = Math.PI;
            }
            const savedCam = !isSameBoardUpdate ? getPcb3dCameraState(pcb3dGlbPath) : null;
            if (savedCam && controlsRef.current) {
                camera.position.set(savedCam.position[0], savedCam.position[1], savedCam.position[2]);
                controlsRef.current.target.set(savedCam.target[0], savedCam.target[1], savedCam.target[2]);
                if (typeof savedCam.zoom === 'number') {
                    camera.zoom = savedCam.zoom;
                    camera.updateProjectionMatrix();
                }
                controlsRef.current.update();
                requestRenderRef.current?.(false);
            } else if (!isSameBoardUpdate) {
                const locked = placementCtrlRef.current?.lockSideRef.current ?? 'free';
                setCameraPreset(locked !== 'free' ? locked : 'iso', false);
            } else if (pendingPostAutoLayoutIsoRef.current) {
                pendingPostAutoLayoutIsoRef.current = false;
                setIsEditMode(false);
                setNavMode('rotate');
                if (placementCtrlRef.current.lockSide !== 'free') {
                    placementCtrlRef.current.handleChangeLockSide('free');
                }
                setCameraPreset('iso', true);
            } else {
                const hasChoreo = Boolean(
                    useEcadChoreographyStore.getState().pcbPlacement?.active ||
                    useEcadChoreographyStore.getState().pcbRouting?.active
                );
                requestRenderRef.current?.(hasChoreo);
            }
            setIsLoadingModel(false);
            setModelReadyToken((v) => v + 1);
        };

        const glbUrl = `${convertFileSrc(pcb3dGlbPath)}?r=${encodeURIComponent(pcb3dRevision || '0')}`;
        const loadFallbackUrl = () => {
            loader.load(glbUrl, onGltfLoaded, undefined, (err) => {
                if (!cancelled) {
                    setIsLoadingModel(false);
                    setLoadError((err as any)?.message || 'Failed loading 3D GLB');
                }
            });
        };

        loadPcb3dGlbBinary(pcb3dGlbPath, pcb3dRevision)
            .then((buf) => {
                if (cancelled) return;
                loader.parse(buf, '', onGltfLoaded, (err) => {
                    if (!cancelled) {
                        setIsLoadingModel(false);
                        setLoadError((err as any)?.message || 'Failed parsing 3D GLB');
                    }
                });
            })
            .catch(() => {
                if (!cancelled) loadFallbackUrl();
            });

        return () => {
            cancelled = true;
        };
    }, [pcb3dGlbPath, pcb3dRevision, setCameraPreset]);

    useEffect(() => {
        if (fitSignal > 0) {
            const locked = placementCtrlRef.current?.lockSideRef.current ?? 'free';
            setCameraPreset(locked !== 'free' ? locked : 'iso', true);
        }
    }, [fitSignal, setCameraPreset]);

    useEffect(() => {
        if (!isActive) return;
        const host = mountRef.current;
        const cam = cameraRef.current;
        const renderer = rendererRef.current;
        if (host && cam && renderer && host.clientWidth > 0 && host.clientHeight > 0) {
            cam.aspect = host.clientWidth / host.clientHeight;
            cam.updateProjectionMatrix();
            renderer.setSize(host.clientWidth, host.clientHeight, false);
        }
        requestRenderRef.current?.(false);
    }, [isActive]);

    syncBoardVisualModesRef.current = syncBoardVisualModes;

    // Sync X-Ray, Parts toggle, and Dim Others whenever visual toggles or selection change
    useEffect(() => {
        syncBoardVisualModes();
        requestRenderRef.current?.(false);
    }, [syncBoardVisualModes, modelReadyToken]);

    // 3. Component & Net selection in 3D: directly color the component(s), dim others, and smoothly rotate camera
    useEffect(() => {
        const scene = sceneRef.current;
        const cam = cameraRef.current;
        const ctrl = controlsRef.current;
        if (!scene) return;

        clearHighlightGroup();

        if (!selectedRef && !selectedNet) {
            requestRenderRef.current?.(false);
            return;
        }

        const group = new THREE.Group();
        highlightGroupRef.current = group;
        scene.add(group);

        const boxes = componentBoxesRef.current;
        const boardBounds = boundsRef.current;
        const substrateMidY = boardBounds?.substrateMidY ?? 0;

        const addComponentHighlightMesh = (refUpper: string, colorHex: number, emissiveHex: number) => {
            const box = boxes.get(refUpper);
            if (!box || box.isEmpty()) return null;

            const size = box.getSize(new THREE.Vector3());
            const center = box.getCenter(new THREE.Vector3());
            const compGeo = componentHighlightGeosRef.current.get(refUpper);

            const highlightMat = new THREE.MeshStandardMaterial({
                color: colorHex,
                emissive: emissiveHex,
                emissiveIntensity: 0.85,
                roughness: 0.22,
                metalness: 0.18,
                transparent: true,
                opacity: 0.9,
                polygonOffset: true,
                polygonOffsetFactor: -1.8,
                polygonOffsetUnits: -1.8,
                side: THREE.FrontSide,
                depthWrite: false,
            });

            let mesh: THREE.Mesh;
            if (compGeo) {
                mesh = new THREE.Mesh(compGeo, highlightMat);
                mesh.userData = { ownsGeometry: false };
            } else {
                const fallbackGeo = new THREE.BoxGeometry(
                    Math.max(size.x * 1.03, 0.0008),
                    Math.max(size.y * 1.03, 0.0004),
                    Math.max(size.z * 1.03, 0.0008)
                );
                fallbackGeo.translate(center.x, center.y, center.z);
                mesh = new THREE.Mesh(fallbackGeo, highlightMat);
                mesh.userData = { ownsGeometry: true };
            }
            mesh.renderOrder = 10;
            group.add(mesh);
            return { box, size, center };
        };

        // Build actual 3D routed copper traces, multi-level vias & connected soldering pads for `selectedNet`
        if (selectedNet && !simOpen) {
            const builtNet = buildPcb3dNetCopperHighlightGroup({
                netName: selectedNet,
                mode: 'selected',
                copperIndex: pcbCopperIndexRef.current,
                boardToWorld: boardToWorldRef.current,
                footprints: project?.pcb_footprints,
                netlist,
            });
            if (builtNet.group.children.length > 0) {
                group.add(builtNet.group);
            }
        }

        if (!selectedRef || (simOpen && pcbSimMode !== 'thermal')) {
            requestRenderRef.current?.(false);
            return;
        }

        const upper = selectedRef.trim().toUpperCase();
        const box = boxes.get(upper) || boxes.get(selectedRef);
        if (!box || box.isEmpty()) {
            requestRenderRef.current?.(false);
            return;
        }

        const center = box.getCenter(new THREE.Vector3());
        const side: 'top' | 'bottom' =
            componentSidesRef.current.get(upper) ||
            (center.y < substrateMidY ? 'bottom' : 'top');

        const compInfo = addComponentHighlightMesh(
            upper,
            side === 'bottom' ? 0xf59e0b : 0x0ea5e9,
            side === 'bottom' ? 0xd97706 : 0x0284c7
        );

        const nameMarker = createPcb3dSelectedNameMarker({
            reference: upper,
            side,
            box: compInfo?.box ?? box,
            boardRadius: boardBounds?.radius ?? 0.05,
        });
        selectedNameMarkerRef.current = nameMarker;
        group.add(nameMarker.group);

        const skipFocus = skipNextCameraFocusRef.current;
        skipNextCameraFocusRef.current = false;

        // Smoothly glide camera to focus the component while preserving user's viewing angle & tilt
        if (!skipFocus && placementCtrlRef.current?.lockSideRef.current === 'free' && compInfo && cam && ctrl && boardBounds) {
            setActivePreset(null);
            const curOffset = cam.position.clone().sub(ctrl.target);
            let curDist = curOffset.length();
            const boardR = Math.max(boardBounds.radius, 0.02);

            // Maintain the user's current viewing direction vector without forced pitch or azimuth distortion
            let viewDir: THREE.Vector3;
            if (curDist < 1e-4) {
                viewDir = new THREE.Vector3(0.62, side === 'bottom' ? -0.76 : 0.76, 0.62).normalize();
                curDist = boardR * 1.15;
            } else {
                viewDir = curOffset.clone().normalize();
            }

            // Only flip vertical orientation if component is on the opposite side of the PCB
            const isCamLookingFromTop = viewDir.y >= 0;
            const compOnBottom = side === 'bottom';
            if (compOnBottom && isCamLookingFromTop) {
                viewDir.y = -Math.max(Math.abs(viewDir.y), 0.25);
                viewDir.normalize();
            } else if (!compOnBottom && !isCamLookingFromTop) {
                viewDir.y = Math.max(Math.abs(viewDir.y), 0.25);
                viewDir.normalize();
            }

            // Keep user's chosen close-up zoom intact; pull in only if very far out
            let focusDist = curDist;
            const minFocusDist = Math.max(boardR * 0.01, 0.0005);
            if (focusDist > boardR * 1.5) {
                focusDist = boardR * 1.15;
            } else if (focusDist < minFocusDist) {
                focusDist = minFocusDist;
            }

            const targetCamPos = compInfo.center.clone().addScaledVector(viewDir, focusDist);
            animateCameraTo(compInfo.center, targetCamPos, 380);
        } else {
            requestRenderRef.current?.(false);
        }
    }, [selectedRef, selectedNet, simOpen, pcbSimMode, netlist, project?.pcb_footprints, copperIndexVersion, modelReadyToken, animateCameraTo, clearHighlightGroup]);


    const getCompareTransform = useCallback(() => {
        const data = compareLayersDataRef.current;
        return computeSvgToWorldTransform(
            boardToWorldRef.current,
            data.boardToSvg,
            substrateBoxRef.current,
            boundsRef.current?.center ?? null,
            boundsRef.current?.radius ?? 0.05,
            data.viewBox,
            data.svgEdgeBounds
        );
    }, []);

    const paintLeftCompareCrosshair = useCallback(() => {
        const overlay = compareLeftCrosshairCanvasRef.current;
        if (!overlay) return;
        drawCompareCrosshairOverlay(
            overlay,
            compareSharedVpRef.current,
            compareCrosshairRef.current,
            'left',
            false,
            0
        );
    }, []);

    const scheduleLeftCompareCrosshair = useCallback(() => {
        if (compareLeftCrosshairRafRef.current) return;
        compareLeftCrosshairRafRef.current = requestAnimationFrame(() => {
            compareLeftCrosshairRafRef.current = 0;
            paintLeftCompareCrosshair();
        });
    }, [paintLeftCompareCrosshair]);

    const handleCompareRegisterRightHooks = useCallback(
        (_paneId: 'left' | 'right', hooks: ComparePaneSyncHooks | null) => {
            compareRightHooksRef.current = hooks;
        },
        []
    );

    const handleCompareSyncCrosshairPaint = useCallback(() => {
        scheduleLeftCompareCrosshair();
        compareRightHooksRef.current?.scheduleCrosshair();
    }, [scheduleLeftCompareCrosshair]);

    const applySharedVpTo3d = useCallback(
        (moving: boolean) => {
            if (!compare3dOpenRef.current) return;
            const cam = cameraRef.current;
            const ctrl = controlsRef.current;
            const host = mountRef.current;
            const tf = getCompareTransform();
            if (!cam || !ctrl || !host || !tf) return;
            const cw = host.clientWidth;
            const ch = host.clientHeight;
            if (cw <= 0 || ch <= 0) return;

            const vp = compareSharedVpRef.current;
            const vb = compareLayersDataRef.current.viewBox;
            if (!vp.initialized && vb) {
                fitSharedViewportToBoard(vp, vb, cw, ch);
            }
            if (!vp.initialized) return;

            isApplyingCompareFrom2dRef.current = true;
            try {
                transitionRef.current = null;
                applySharedViewportTo3dTopCamera(vp, tf, cam, ctrl, ch);
                requestRenderRef.current?.(moving);
            } finally {
                isApplyingCompareFrom2dRef.current = false;
            }
        },
        [getCompareTransform]
    );
    applySharedVpTo3dRef.current = applySharedVpTo3d;

    const sync2dFrom3dCompare = useCallback(
        (moving: boolean) => {
            if (!compare3dOpenRef.current || isApplyingCompareFrom2dRef.current) return;
            const cam = cameraRef.current;
            const ctrl = controlsRef.current;
            const host = mountRef.current;
            const tf = getCompareTransform();
            if (!cam || !ctrl || !host || !tf) return;
            const ch = host.clientHeight;
            if (ch <= 0) return;
            if (syncSharedViewportFrom3dTopCamera(compareSharedVpRef.current, tf, cam, ctrl, ch)) {
                compareRightHooksRef.current?.schedulePaint(moving);
                scheduleLeftCompareCrosshair();
            }
        },
        [getCompareTransform, scheduleLeftCompareCrosshair]
    );
    sync2dFrom3dCompareRef.current = sync2dFrom3dCompare;

    const handleCompareSyncViewportPaint = useCallback(
        (moving: boolean) => {
            const vp = compareSharedVpRef.current;
            const vb = compareLayersDataRef.current.viewBox;
            const host = mountRef.current;
            if (!vp.initialized && vb && host && host.clientWidth > 0 && host.clientHeight > 0) {
                fitSharedViewportToBoard(vp, vb, host.clientWidth, host.clientHeight);
            }
            applySharedVpTo3d(moving);
            compareRightHooksRef.current?.schedulePaint(moving);
            scheduleLeftCompareCrosshair();
        },
        [applySharedVpTo3d, scheduleLeftCompareCrosshair]
    );

    const resetCompareFit = useCallback(() => {
        compareSharedVpRef.current.initialized = false;
        const vb = compareLayersDataRef.current.viewBox;
        const host = mountRef.current;
        if (vb && host && host.clientWidth > 0 && host.clientHeight > 0) {
            fitSharedViewportToBoard(compareSharedVpRef.current, vb, host.clientWidth, host.clientHeight);
        } else {
            setCameraPreset('top', false);
        }
        handleCompareSyncViewportPaint(false);
    }, [handleCompareSyncViewportPaint, setCameraPreset]);

    const enterCompare3d = useCallback(() => {
        const cam = cameraRef.current;
        const ctrl = controlsRef.current;
        if (cam && ctrl) {
            comparePrevStateRef.current = {
                navMode: navModeRef.current,
                preset: activePresetRef.current,
                camPos: cam.position.clone(),
                target: ctrl.target.clone(),
            };
        }
        setIsEditMode(false);
        if (placementCtrlRef.current.lockSide !== 'free') {
            placementCtrlRef.current.handleChangeLockSide('free');
        }
        setNavMode('pan');
        setActivePreset('top');
        compareSharedVpRef.current.initialized = false;
        compareCrosshairRef.current = null;
        setCompare3dOpen(true);
    }, []);
    enterCompare3dRef.current = enterCompare3d;

    const exitCompare3d = useCallback(() => {
        compareCrosshairRef.current = null;
        setCompare3dOpen(false);
        if (sceneRef.current) {
            sceneRef.current.background = new THREE.Color(0x12151d);
        }
        const prev = comparePrevStateRef.current;
        comparePrevStateRef.current = null;
        if (prev) {
            setNavMode(prev.navMode);
            if (prev.preset) {
                setCameraPreset(prev.preset, true);
            } else {
                animateCameraTo(prev.target, prev.camPos, 320);
            }
        } else {
            setNavMode('rotate');
            setCameraPreset('iso', true);
        }
        requestRenderRef.current?.(false);
    }, [animateCameraTo, setCameraPreset]);
    exitCompare3dRef.current = exitCompare3d;

    useEffect(() => {
        if (!compare3dOpen) {
            if (sceneRef.current) {
                sceneRef.current.background = new THREE.Color(0x12151d);
            }
            requestRenderRef.current?.(false);
            return;
        }
        if (sceneRef.current) {
            sceneRef.current.background = new THREE.Color(0x090b0e);
        }
        if (gridRef.current) {
            gridRef.current.visible = false;
        }
        let raf1 = 0;
        let raf2 = 0;
        raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => {
                if (!compare3dOpenRef.current) return;
                const host = mountRef.current;
                const cam = cameraRef.current;
                const ren = rendererRef.current;
                if (host && cam && ren && host.clientWidth > 0 && host.clientHeight > 0) {
                    cam.aspect = host.clientWidth / host.clientHeight;
                    cam.updateProjectionMatrix();
                    ren.setSize(host.clientWidth, host.clientHeight, false);
                }
                if (compareLayersDataRef.current.viewBox) {
                    compareSharedVpRef.current.initialized = false;
                    handleCompareSyncViewportPaint(false);
                } else {
                    setCameraPreset('top', false);
                    requestRenderRef.current?.(false);
                }
            });
        });
        return () => {
            if (raf1) cancelAnimationFrame(raf1);
            if (raf2) cancelAnimationFrame(raf2);
        };
    }, [
        compare3dOpen,
        compareLayersData.viewBox,
        compareLayersData.boardToSvg,
        modelReadyToken,
        handleCompareSyncViewportPaint,
        setCameraPreset,
    ]);

    useEffect(() => {
        if (!compare3dOpen || compareLayersData.layers.length === 0) return;
        const names = compareLayersData.layers.map((l) => l.name);
        setCompareLayerName((prev) => {
            if (names.includes(prev)) return prev;
            if (names.includes('F.Cu')) return 'F.Cu';
            if (names.includes('B.Cu')) return 'B.Cu';
            return names[0] || '';
        });
    }, [compare3dOpen, compareLayersData.layers]);

    useEffect(() => {
        compareSharedVpRef.current.initialized = false;
        if (!project?.pcb_path && compare3dOpenRef.current) {
            setCompare3dOpen(false);
        }
    }, [project?.pcb_path]);

    const exitEditMode = useCallback(() => {
        setIsEditMode(false);
        setNavMode('rotate');
        if (placementCtrlRef.current.lockSide !== 'free') {
            placementCtrlRef.current.handleChangeLockSide('free');
        }
    }, []);
    exitEditModeRef.current = exitEditMode;

    useEffect(() => {
        if (!isEditMode) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if ((placementCtrlRef.current?.effectiveSelectedRefsRef.current.length ?? 0) > 0) return;
            exitEditMode();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isEditMode, exitEditMode]);

    useEffect(() => {
        if (!compare3dOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                exitCompare3d();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            if (compareLeftCrosshairRafRef.current) {
                cancelAnimationFrame(compareLeftCrosshairRafRef.current);
                compareLeftCrosshairRafRef.current = 0;
            }
        };
    }, [compare3dOpen, exitCompare3d]);

    const activeCompareLayer = useMemo(
        () =>
            compareLayersData.layers.find((l) => l.name === compareLayerName) ||
            compareLayersData.layers[0] ||
            null,
        [compareLayersData.layers, compareLayerName]
    );
    const compareOutlineLayer = useMemo(
        () => compareLayersData.layers.find((l) => l.name === 'Edge.Cuts') || null,
        [compareLayersData.layers]
    );

    return (
        <div className="relative flex-1 min-w-0 h-full overflow-hidden bg-[#0E1117] select-none">
            <div
                data-ecad-compare-root={compare3dOpen ? '3d_pcb' : undefined}
                className={
                    compare3dOpen
                        ? 'w-full h-full flex items-stretch gap-3 px-4 pt-14 pb-16 overflow-hidden'
                        : 'w-full h-full'
                }
            >
                <div
                    data-ecad-compare-pane={compare3dOpen ? 'left' : undefined}
                    data-ecad-compare-label={compare3dOpen ? '3D Top View' : undefined}
                    className={
                        compare3dOpen
                            ? 'relative flex-1 min-w-0 h-full rounded-xl bg-[#161B24] flex flex-col overflow-hidden'
                            : 'relative w-full h-full'
                    }
                    style={compare3dOpen ? { boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)' } : undefined}
                >
                    {compare3dOpen && (
                        <div className="h-10 px-3 bg-[#181D26] flex items-center justify-between gap-2 shrink-0 relative z-20">
                            <div className="flex items-center gap-2 min-w-0">
                                <span className="text-[10px] font-mono uppercase tracking-wider text-[#64748B] shrink-0">
                                    Left
                                </span>
                                <div className="h-7 px-2.5 rounded-lg bg-[#222834] text-white text-[12px] font-mono font-semibold flex items-center gap-2">
                                    <span className="material-symbols-outlined text-[15px] text-[#38BDF8] shrink-0">
                                        view_in_ar
                                    </span>
                                    <span className="truncate">3D Top View</span>
                                    <span className="text-[10px] text-[#94A3B8] font-sans font-normal hidden sm:inline">
                                        Top Surface
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                                <button
                                    type="button"
                                    onClick={resetCompareFit}
                                    title="Fit both views to board"
                                    className="h-7 px-2 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer border-0 transition-colors"
                                >
                                    <span className="material-symbols-outlined text-[14px]">fit_screen</span>
                                    <span className="hidden sm:inline">Fit</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={exitCompare3d}
                                    title="Exit Compare (Esc)"
                                    className="h-7 w-7 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                                >
                                    <span className="material-symbols-outlined text-[15px]">close</span>
                                </button>
                            </div>
                        </div>
                    )}
                    <div
                        className={compare3dOpen ? 'relative flex-1 min-w-0 min-h-0 bg-[#090B0E]' : 'relative w-full h-full min-w-0'}
                        onMouseMove={(e) => {
                            if (!compare3dOpenRef.current) return;
                            const host = mountRef.current;
                            const vp = compareSharedVpRef.current;
                            if (!host || !vp.initialized) return;
                            const rect = host.getBoundingClientRect();
                            const sx = e.clientX - rect.left;
                            const sy = e.clientY - rect.top;
                            const pt = screenToBoard(sx, sy, rect.width, rect.height, vp, false, 0);
                            compareCrosshairRef.current = { x: pt.x, y: pt.y, source: 'left' };
                            handleCompareSyncCrosshairPaint();
                        }}
                        onMouseLeave={() => {
                            if (!compare3dOpenRef.current) return;
                            if (compareCrosshairRef.current?.source === 'left') {
                                compareCrosshairRef.current = null;
                                handleCompareSyncCrosshairPaint();
                            }
                        }}
                    >
                        <div
                            ref={mountRef}
                            onDoubleClick={() => {
                                if (compare3dOpenRef.current) {
                                    resetCompareFit();
                                    return;
                                }
                                if (!isSnipLockedRef.current) {
                                    const locked = placementCtrlRef.current?.lockSideRef.current ?? 'free';
                                    setCameraPreset(locked !== 'free' ? locked : 'iso', true);
                                }
                            }}
                            className="w-full h-full"
                        />
                        {compare3dOpen && (
                            <canvas
                                ref={compareLeftCrosshairCanvasRef}
                                data-compare-crosshair="true"
                                className="pointer-events-none absolute inset-0 w-full h-full z-10"
                            />
                        )}
                    </div>
                </div>

                {compare3dOpen && (
                    compareLayersData.layers.length > 0 && compareLayersData.viewBox ? (
                        <Pcb2dComparePane
                            paneId="right"
                            label="Right"
                            layer={activeCompareLayer}
                            outlineLayer={compareOutlineLayer}
                            layers={compareLayersData.layers}
                            viewBox={compareLayersData.viewBox}
                            flipped={false}
                            rotationDeg={0}
                            selectedComp={compareLayersData.selectedCompBox}
                            sharedVpRef={compareSharedVpRef}
                            crosshairBoardRef={compareCrosshairRef}
                            registerSyncHooks={handleCompareRegisterRightHooks}
                            onSyncViewportPaint={handleCompareSyncViewportPaint}
                            onSyncCrosshairPaint={handleCompareSyncCrosshairPaint}
                            onSelectLayer={(name) => setCompareLayerName(name)}
                        />
                    ) : (
                        <div
                            className="relative flex-1 min-w-0 h-full rounded-xl bg-[#161B24] flex flex-col overflow-hidden"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)' }}
                        >
                            <div className="h-10 px-3 bg-[#181D26] flex items-center gap-2 shrink-0">
                                <span className="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
                                    Right
                                </span>
                                <span className="text-[12px] font-mono font-semibold text-[#CBD5E1]">
                                    PCB Layer
                                </span>
                            </div>
                            <div className="flex-1 min-h-0 bg-[#090B0E] flex items-center justify-center gap-2 text-[12px] text-[#94A3B8]">
                                {compareLayersData.isLoading ? (
                                    <>
                                        <span className="w-4 h-4 rounded-full border-2 border-[#38BDF8]/30 border-t-[#38BDF8] animate-spin" />
                                        <span>Loading PCB layers...</span>
                                    </>
                                ) : (
                                    <span>No PCB layers available to compare</span>
                                )}
                            </div>
                        </div>
                    )
                )}
            </div>

            {!loadError && modelReadyToken > 0 && !isLoadingModel && !isRendering && lastError && (
                <div
                    className="absolute top-14 left-1/2 -translate-x-1/2 z-30 max-w-lg rounded-[10px] bg-card px-3 py-1.5 flex items-center gap-2 text-[11px] text-[#F87171] border-0"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                >
                    <span className="material-symbols-outlined text-[14px] shrink-0">error</span>
                    <span className="truncate">{lastError}</span>
                    <button
                        type="button"
                        onClick={() => useEcadStore.setState({ lastError: null })}
                        className="text-text-secondary hover:text-white shrink-0 leading-none"
                        title="Dismiss"
                    >
                        <span className="material-symbols-outlined text-[14px]">close</span>
                    </button>
                </div>
            )}

            {loadError || (!modelReadyToken && !isLoadingModel && !isRendering && lastError) ? (
                <div className="absolute inset-0 z-10 bg-[#0E1117] flex items-center justify-center text-[13px] text-[#F87171] px-6 text-center">
                    {loadError || lastError}
                </div>
            ) : (liveBuildSnapshot || autoLayoutProgress) && (modelReadyToken > 0 || (liveBuildSnapshot?.footprints?.length ?? 0) > 0 || (liveBuildSnapshot?.traces?.length ?? 0) > 0) ? (
                <>
                {/* Top-Left Animated Live Placement & Routing Indicator + Multi-Layer Color Legend */}
                <div
                    className="pointer-events-none absolute top-14 left-3 z-30 rounded-xl bg-[#161B24] border-0 px-3 py-2 flex items-center gap-2.5 text-[11px] text-[#E2E8F0]"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                >
                    <span className="relative flex h-2.5 w-2.5 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#38BDF8] opacity-75" />
                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#38BDF8]" />
                    </span>
                    <span className="font-medium text-white truncate max-w-[210px]">
                        {liveBuildSnapshot?.label || autoLayoutProgress?.label || 'Routing'}
                    </span>
                    {(isAutoRoutingStage || (liveBuildSnapshot?.traces?.length ?? 0) > 0) && (
                        <div className="flex items-center gap-2 pl-2 border-l border-white/10 text-[10px] font-mono text-[#CBD5E1]">
                            <span className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                                F.Cu
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="w-2 h-2 rounded-full bg-[#3B82F6]" />
                                B.Cu
                            </span>
                            {liveBuildSnapshot?.traces?.some((t) => t.layer === 'In1.Cu') && (
                                <span className="flex items-center gap-1">
                                    <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                                    In1
                                </span>
                            )}
                            {liveBuildSnapshot?.traces?.some((t) => t.layer === 'In2.Cu') && (
                                <span className="flex items-center gap-1">
                                    <span className="w-2 h-2 rounded-full bg-[#A855F7]" />
                                    In2
                                </span>
                            )}
                        </div>
                    )}
                </div>
                <div
                    className="pointer-events-none absolute bottom-4 left-4 z-30 rounded-xl bg-[#161B24] border-0 px-3.5 py-2 flex items-center gap-3 text-[11px] text-[#CBD5E1]"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                >
                    {(liveBuildSnapshot?.footprints?.length ?? project?.pcb_footprints?.length ?? 0) > 0 && (
                        <span className="font-mono tabular-nums">
                            {liveBuildSnapshot?.footprints?.length ?? project?.pcb_footprints?.length ?? 0} Parts
                        </span>
                    )}
                    {(liveBuildSnapshot?.traces?.length ?? 0) > 0 && (
                        <>
                            <span className="flex items-center gap-1.5 font-mono tabular-nums">
                                <span className="w-2 h-2 rounded-full bg-[#EAB308]" />
                                {liveBuildSnapshot!.traces!.length} Traces
                            </span>
                            <span className="flex items-center gap-1.5 font-mono tabular-nums">
                                <span className="w-2 h-2 rounded-full bg-[#38BDF8]" />
                                {liveBuildSnapshot?.vias?.length ?? 0} Vias
                            </span>
                        </>
                    )}
                    {false && liveBuildSnapshot?.router_stats && liveBuildSnapshot.router_stats.incomplete >= 0 && (
                        <span className="font-mono tabular-nums text-[#94A3B8]">
                            {liveBuildSnapshot.router_stats.incomplete === 0
                                ? '0 Unrouted'
                                : `${liveBuildSnapshot.router_stats.incomplete} Left`}
                        </span>
                    )}
                </div>
                </>
            ) : (liveBuildSnapshot || autoLayoutProgress) && !modelReadyToken ? (
                <EcadLoadingOverlay label={autoLayoutProgress?.label || 'Building PCB'} kind="3d" />
            ) : (isLoadingModel || isRendering || Boolean(pcb3dGlbPath) || Boolean(project?.pcb_path)) && !modelReadyToken && !loadError ? (
                <EcadLoadingOverlay label="3D Model" kind="3d" />
            ) : !pcb3dGlbPath && !project?.pcb_path ? (
                <PcbEmptyStateCard kind="pcb_3d" />
            ) : !pcb3dGlbPath ? (
                <div className="absolute inset-0 z-10 bg-[#0E1117] flex items-center justify-center text-[13px] text-[#94A3B8]">
                    No PCB 3D model
                </div>
            ) : null}

            {!compare3dOpen && modelReadyToken > 0 && !loadError && (
                <InlineTooltip label="Top View" side="left">
                    <button
                        type="button"
                        aria-label="Board Top Orientation"
                        onClick={() => {
                            setNavMode('pan');
                            if (placementCtrl.lockSide !== 'free') {
                                placementCtrl.handleChangeLockSide('top');
                            }
                            setCameraPreset('top', true);
                        }}
                        className="absolute bottom-4 right-4 z-30 h-10 w-11 rounded-xl bg-[#161B24] hover:bg-[#222834] border-0 flex flex-col items-center justify-center cursor-pointer transition-colors"
                        style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                    >
                        <div
                            ref={compassNeedleRef}
                            className="flex flex-col items-center leading-none transition-transform duration-75"
                        >
                            <span className="text-[9px] text-[#38BDF8] font-bold leading-none">▲</span>
                            <span className="text-[9px] font-mono font-bold tracking-wider text-[#E2E8F0] leading-none mt-0.5">TOP</span>
                        </div>
                    </button>
                </InlineTooltip>
            )}

            {/* Concise Edit Guidance Cue when Edit mode active & nothing selected */}
            {isEditMode &&
                !isRendering &&
                !autoLayoutProgress &&
                !draggingComp &&
                placementCtrl.effectiveSelectedRefs.length === 0 &&
                Boolean(project?.pcb_path && pcb3dGlbPath && !loadError) && (
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={exitEditMode}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
                                e.preventDefault();
                                exitEditMode();
                            }
                        }}
                        title="Click to exit edit mode"
                        className="pointer-events-auto absolute top-14 left-1/2 -translate-x-1/2 z-20 h-8 rounded-[10px] bg-[#161B24] hover:bg-[#222834] border-0 pl-3 pr-1.5 flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer transition-colors"
                        style={{ boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)' }}
                    >
                        <span className="material-symbols-outlined text-[14px] text-[#38BDF8]">touch_app</span>
                        <span>Select component to move</span>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                exitEditMode();
                            }}
                            aria-label="Exit edit mode"
                            title="Exit edit mode"
                            className="w-5 h-5 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-white/10 transition-colors border-0 bg-transparent cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-[14px]">close</span>
                        </button>
                    </div>
                )}

            {/* Live Drag Component Tag (Reference + Footprint) */}
            {draggingComp && (
                <div
                    className="pointer-events-none absolute z-30 h-7 rounded-lg bg-[#161B24] px-2.5 flex items-center gap-1.5 text-[11px] text-text-primary"
                    style={{
                        left: `${draggingComp.x}px`,
                        top: `${draggingComp.y}px`,
                        boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)',
                    }}
                >
                    <span
                        className={`material-symbols-outlined text-[12px] shrink-0 ${
                            draggingComp.side === 'bottom' ? 'text-[#FBBF24]' : 'text-[#38BDF8]'
                        }`}
                    >
                        {draggingComp.side === 'bottom' ? 'arrow_downward' : 'arrow_upward'}
                    </span>
                    <span className="font-mono font-semibold text-white">{draggingComp.reference}</span>
                    {draggingComp.value && (
                        <span className="text-[#CBD5E1] max-w-[120px] truncate">
                            {draggingComp.value}
                        </span>
                    )}
                </div>
            )}

            {/* Floating 3D Component Hover Tag */}
            {hoveredComp && !draggingComp && (
                <div
                    className="pointer-events-none absolute z-30 h-7 rounded-lg bg-card px-2.5 flex items-center gap-1.5 text-[11px] text-text-primary"
                    style={{
                        left: `${hoveredComp.x}px`,
                        top: `${hoveredComp.y}px`,
                        boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)',
                    }}
                >
                    <span
                        className={`material-symbols-outlined text-[12px] shrink-0 ${
                            hoveredComp.side === 'bottom' ? 'text-[#FBBF24]' : 'text-[#38BDF8]'
                        }`}
                    >
                        {hoveredComp.side === 'bottom' ? 'arrow_downward' : 'arrow_upward'}
                    </span>
                    <span className="font-mono font-semibold text-white">{hoveredComp.reference}</span>
                    {hoveredComp.value && (
                        <span className="text-text-secondary max-w-[120px] truncate">{hoveredComp.value}</span>
                    )}
                </div>
            )}

            {/* Floating 3D Copper Trace / Via Net Hover Tag */}
            {hoveredNet && !hoveredComp && (
                <div
                    className="pointer-events-none absolute z-30 h-7 rounded-lg bg-card px-2.5 flex items-center gap-1.5 text-[11px] text-text-primary"
                    style={{
                        left: `${hoveredNet.x}px`,
                        top: `${hoveredNet.y}px`,
                        boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)',
                    }}
                >
                    <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                    <span className="font-mono font-semibold text-[#34D399]">
                        {formatNetDisplayName(hoveredNet.netName)}
                    </span>
                    <span className="text-[10px] font-mono text-text-secondary px-1.5 py-0.5 rounded bg-elevated">
                        {hoveredNet.layer}
                    </span>
                </div>
            )}



            {!hideDocks && !compare3dOpen && (Boolean(project?.pcb_path && pcb3dGlbPath && !loadError) || Boolean(selectedComponentInfo || selectedNet)) && (
                <Pcb3dPlacementToolbar
                    canEditPlacement={Boolean(project?.pcb_path && pcb3dGlbPath && !loadError)}
                    lockSide={placementCtrl.lockSide}
                    showGrid={placementCtrl.showGrid}
                    onToggleGrid={placementCtrl.toggleShowGrid}
                    gridStepMm={placementCtrl.gridStepMm}
                    onChangeGridStepMm={placementCtrl.handleChangeGridStepMm}
                    selectedRefs={placementCtrl.effectiveSelectedRefs}
                    selectedComponentInfo={selectedComponentInfo}
                    selectedNetDisplay={
                        selectedNet
                            ? formatNetDisplayName(
                                  (netlist?.nets || []).find((n) => n.name === selectedNet) || selectedNet
                              )
                            : null
                    }
                    dimOthers={pcb3dDimOthers}
                    onToggleDimOthers={() => setPcb3dDimOthers(!pcb3dDimOthers)}
                    onClearSelection={() => {
                        selectRef(null);
                        selectNet(null);
                    }}
                    canViewSchematic={Boolean(project?.root_sch_path)}
                    onViewSchematic={() => setActiveTab('schematic')}
                    canViewPcb={Boolean(project?.pcb_path)}
                    onViewPcb={() => setActiveTab('pcb_2d')}
                    onMentionInArc={
                        selectedComponentInfo
                            ? () => {
                                  const st = useEcadStore.getState();
                                  mentionCircuitComponentToArc({
                                      reference: selectedComponentInfo.reference,
                                      value: selectedComponentInfo.value,
                                      project: st.project,
                                      netlist: st.netlist,
                                      activeTab: st.activeTab,
                                      activeSheetIndex: st.activeSheetIndex,
                                      pcb2dStack3d: st.pcb2dStack3d,
                                  });
                              }
                            : undefined
                    }
                    collisionCount={placementCtrl.collidingRefs.size}
                    placementDirty={pcbPlacementDirty}
                    isRoutingDeferred={isRoutingDeferredPcb}
                    copperDrcReport={pcbCopperDrcReport}
                    isCheckingCopperDrc={isCheckingCopperDrc}
                    onFixCopperShorts={() => {
                        void fixPcb3dCopperShorts();
                    }}
                    canUndo={useGitHistoryForPcb ? effectivePcbCanUndo : placementCtrl.canUndo}
                    canRedo={useGitHistoryForPcb ? effectivePcbCanRedo : placementCtrl.canRedo}
                    onUndo={useGitHistoryForPcb ? () => { void handlePcbGitUndo(); } : placementCtrl.handleUndo}
                    onRedo={useGitHistoryForPcb ? () => { void handlePcbGitRedo(); } : placementCtrl.handleRedo}
                    currentVersionTag={pcbGitVcs.historyState?.current_tag ?? null}
                    currentVersionDateLabel={pcbGitVcs.historyState?.current_date_label ?? null}
                    undoTargetTag={pcbGitVcs.historyState?.undo_target_tag ?? null}
                    redoTargetTag={pcbGitVcs.historyState?.redo_target_tag ?? null}
                    isGitPanelOpen={Boolean(isInspectorOpen && inspectorTab === 'git')}
                    onToggleGitPanel={project?.project_root ? handleToggleGitPanel : undefined}
                    hasEdgeFlushSelection={placementCtrl.hasEdgeFlushSelection}
                    isAutoArranging={Boolean(placementCtrl.isAutoArranging || isRendering)}
                    onRotateSelected={placementCtrl.handleRotateSelected}
                    onFlipSelected={placementCtrl.handleFlipSelected}
                    onSnapFlushToEdge={placementCtrl.handleSnapSelectedFlushToEdge}
                    placementSideMode={pcbPlacementSideMode}
                    placementDensityMode={pcbPlacementDensityMode}
                    copperLayersMode={pcbCopperLayersMode}
                    onChangePlacementSideMode={setPcbPlacementSideMode}
                    onChangePlacementDensityMode={setPcbPlacementDensityMode}
                    onChangeCopperLayersMode={setPcbCopperLayersMode}
                    layerWarning={lastAutoLayoutTimings?.layerWarning ?? null}
                    onUpgradeToFourLayers={() => {
                        setPcbCopperLayersMode('4');
                        dismissLayerCongestionWarning();
                        if (project?.root_sch_path) {
                            void autoLayoutAndRoutePcb({ resyncSchematic: false, incremental: false });
                        }
                    }}
                    onDismissLayerWarning={dismissLayerCongestionWarning}
                    onAutoArrange={() => {
                        void placementCtrl.handleAutoArrange3d();
                    }}
                    onApplyPlacementMode={() => {
                        if (placementCtrl.effectiveSelectedRefs.length >= 2) {
                            void placementCtrl.handleAutoArrange3d();
                            return;
                        }
                        if (project?.root_sch_path) {
                            void autoLayoutAndRoutePcb({ resyncSchematic: false, incremental: false });
                            return;
                        }
                        void (async () => {
                            await placementCtrl.handleAutoArrange3d();
                            await runDeferredPcbRouting({ stayIn3d: true });
                        })();
                    }}
                    onAlignSelected={placementCtrl.handleAlignSelected}
                    onClearMultiSelection={placementCtrl.handleClearMultiSelection}
                    onRouteNow={() => {
                        void runDeferredPcbRouting({ stayIn3d: true });
                    }}
                />
            )}
            {!hideDocks && (
                <>
                    {/* Bottom-Center Clean 3D Navigation Dock */}
                    <WorkspaceBottomDock>
                        <LayoutGroup id="pcb3d-presets">
                        <div
                            className="h-9 rounded-xl bg-card px-1.5 flex items-center gap-1 text-[11px] text-text-primary shrink-0"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                        >
                            {([
                                { id: 'iso', icon: 'view_in_ar', label: 'Isometric View (3D Rotate)' },
                                { id: 'top', icon: 'arrow_upward', label: 'Top View' },
                                { id: 'bottom', icon: 'arrow_downward', label: 'Bottom View' },
                            ] as const).map((preset) => {
                                const isActive =
                                    preset.id === 'iso'
                                        ? placementCtrl.lockSide === 'free' && activePreset === 'iso'
                                        : placementCtrl.lockSide === preset.id ||
                                          (placementCtrl.lockSide === 'free' && activePreset === preset.id);
                                return (
                                    <InlineTooltip key={preset.id} label={preset.label} side="top">
                                        <button
                                            type="button"
                                            aria-label={preset.label}
                                            onClick={() => {
                                                if (compare3dOpen) {
                                                    if (preset.id === 'top') {
                                                        resetCompareFit();
                                                        return;
                                                    }
                                                    compareCrosshairRef.current = null;
                                                    comparePrevStateRef.current = null;
                                                    setCompare3dOpen(false);
                                                }
                                                if (preset.id === 'iso') {
                                                    setIsoAssistPulseKey(0);
                                                    setNavModeAssistPulseKey(0);
                                                    setIsEditMode(false);
                                                    setNavMode('rotate');
                                                    placementCtrl.handleChangeLockSide('free');
                                                    setCameraPreset('iso', true);
                                                } else if (isEditMode) {
                                                    setNavMode('pan');
                                                    placementCtrl.handleChangeLockSide(preset.id);
                                                } else {
                                                    if (placementCtrl.lockSide !== 'free') {
                                                        placementCtrl.handleChangeLockSide('free');
                                                    }
                                                    setNavMode('pan');
                                                    setCameraPreset(preset.id, true);
                                                }
                                            }}
                                            className={`relative w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer border-0 ${
                                                isActive
                                                    ? 'text-white'
                                                    : 'bg-elevated hover:bg-[#252C3A] text-[#CBD5E1] hover:text-white'
                                            }`}
                                        >
                                            {isActive && (
                                                <motion.span
                                                    layoutId="pcb3d-preset-pill"
                                                    transition={NO_BOUNCE_TRANSITION}
                                                    className="absolute inset-0 rounded-lg bg-[#2563EB] shadow-sm"
                                                />
                                            )}
                                            {preset.id === 'iso' && !isActive && isoAssistPulseKey > 0 && (
                                                <motion.span
                                                    key={`iso-assist-${isoAssistPulseKey}`}
                                                    initial={{ opacity: 0, scale: 0.92 }}
                                                    animate={{
                                                        opacity: [0, 0.95, 0.12, 0.95, 0],
                                                        scale: [0.95, 1.2, 0.98, 1.2, 1],
                                                    }}
                                                    transition={{ duration: 1.15, times: [0, 0.22, 0.5, 0.76, 1], ease: 'easeInOut' }}
                                                    className="pointer-events-none absolute inset-0 rounded-lg bg-[#38BDF8]/35 ring-2 ring-[#38BDF8]"
                                                />
                                            )}
                                            <motion.span
                                                key={preset.id === 'iso' && !isActive && isoAssistPulseKey > 0 ? `iso-icon-${isoAssistPulseKey}` : preset.id}
                                                animate={
                                                    preset.id === 'iso' && !isActive && isoAssistPulseKey > 0
                                                        ? { scale: [1, 1.22, 1, 1.22, 1] }
                                                        : undefined
                                                }
                                                transition={{ duration: 1.15, times: [0, 0.22, 0.5, 0.76, 1], ease: 'easeInOut' }}
                                                className="material-symbols-outlined text-[15px] relative z-10"
                                            >
                                                {preset.icon}
                                            </motion.span>
                                        </button>
                                    </InlineTooltip>
                                );
                            })}
                        </div>
                        </LayoutGroup>

                        <GlidingDock
                            dockId="pcb3d-tools-dock"
                            compact
                            tooltipSide="top"
                            className="h-9 bg-card px-1.5 text-[11px] text-text-primary shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
                        >
                            <GlidingDockButton
                                itemId="edit-mode"
                                tooltip={isEditMode ? "Exit Edit Mode" : "Edit (Move Components)"}
                                active={isEditMode}
                                activeTone="blue"
                                aria-label="Edit"
                                onClick={() => {
                                    if (compare3dOpen) {
                                        compareCrosshairRef.current = null;
                                        comparePrevStateRef.current = null;
                                        setCompare3dOpen(false);
                                    }
                                    if (isEditMode) {
                                        setIsEditMode(false);
                                        setNavMode('rotate');
                                        placementCtrl.handleChangeLockSide('free');
                                        return;
                                    }
                                    setIsEditMode(true);
                                    setNavMode('pan');
                                    if (placementCtrl.lockSide === 'free') {
                                        placementCtrl.handleChangeLockSide('top');
                                    }
                                }}
                                className={`w-7 h-7 ${!isEditMode ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">edit</span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="nav-mode"
                                tooltip={
                                    placementCtrl.lockSide !== 'free'
                                        ? "Pan / Move Active — Click for 3D Rotate"
                                        : navMode === 'rotate'
                                          ? "Rotate (R) — Click for Move / Pan (M)"
                                          : "Move / Pan (M) — Click for Rotate (R)"
                                }
                                active={placementCtrl.lockSide !== 'free' || navMode === 'pan'}
                                activeTone="blue"
                                aria-label={placementCtrl.lockSide !== 'free' || navMode === 'pan' ? "Pan / Move" : "Rotate"}
                                onClick={() => {
                                    setNavModeAssistPulseKey(0);
                                    setIsoAssistPulseKey(0);
                                    if (compare3dOpen) {
                                        exitCompare3d();
                                        return;
                                    }
                                    if (placementCtrl.lockSide !== 'free') {
                                        setIsEditMode(false);
                                        setNavMode('rotate');
                                        placementCtrl.handleChangeLockSide('free');
                                        return;
                                    }
                                    setNavMode((prev) => (prev === 'rotate' ? 'pan' : 'rotate'));
                                }}
                                className={`relative w-7 h-7 ${placementCtrl.lockSide === 'free' && navMode === 'rotate' ? 'bg-elevated' : ''}`}
                            >
                                {(placementCtrl.lockSide !== 'free' || navMode === 'pan') && navModeAssistPulseKey > 0 && (
                                    <motion.span
                                        key={`nav-assist-${navModeAssistPulseKey}`}
                                        initial={{ opacity: 0 }}
                                        animate={{
                                            opacity: [0, 1, 0.12, 1, 0],
                                        }}
                                        transition={{ duration: 1.15, times: [0, 0.22, 0.5, 0.76, 1], ease: 'easeInOut' }}
                                        className="pointer-events-none absolute inset-0 rounded-lg bg-[#F59E0B]/60 ring-2 ring-inset ring-white/95"
                                    />
                                )}
                                <motion.span
                                    key={
                                        (placementCtrl.lockSide !== 'free' || navMode === 'pan') && navModeAssistPulseKey > 0
                                            ? `nav-icon-${navModeAssistPulseKey}`
                                            : 'nav-icon-idle'
                                    }
                                    animate={
                                        (placementCtrl.lockSide !== 'free' || navMode === 'pan') && navModeAssistPulseKey > 0
                                            ? { scale: [1, 1.24, 1, 1.24, 1] }
                                            : undefined
                                    }
                                    transition={{ duration: 1.15, times: [0, 0.22, 0.5, 0.76, 1], ease: 'easeInOut' }}
                                    className="material-symbols-outlined text-[15px] relative z-10"
                                >
                                    {placementCtrl.lockSide !== 'free' || navMode === 'pan' ? 'pan_tool' : '3d_rotation'}
                                </motion.span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="transparent-mesh"
                                tooltip={pcb3dXray ? "Opaque Mesh" : "Transparent Mesh"}
                                active={pcb3dXray}
                                activeTone="emerald"
                                aria-label="Transparent Mesh"
                                onClick={() => setPcb3dXray(!pcb3dXray)}
                                className={`w-7 h-7 ${!pcb3dXray ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">blur_on</span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="toggle-parts"
                                tooltip={pcb3dShowParts ? "Hide Parts" : "Show Parts"}
                                active={pcb3dShowParts}
                                activeTone="blue"
                                aria-label="Toggle Parts"
                                onClick={() => setPcb3dShowParts(!pcb3dShowParts)}
                                className={`w-7 h-7 ${!pcb3dShowParts ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">memory</span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="toggle-copper"
                                tooltip={pcb3dShowCopper ? "Hide Copper Traces" : "Show Copper Traces"}
                                active={pcb3dShowCopper}
                                activeTone="amber"
                                aria-label="Toggle Copper Traces"
                                onClick={() => setPcb3dShowCopper(!pcb3dShowCopper)}
                                className={`w-7 h-7 ${!pcb3dShowCopper ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">timeline</span>
                            </GlidingDockButton>
                            <div className="h-4 w-px bg-white/[0.08] mx-0.5" />
                            <GlidingDockButton
                                itemId="power-thermal-sim"
                                tooltip={simOpen ? "Hide Power & Signals" : "Power & Signal Analysis"}
                                active={simOpen}
                                activeTone="amber"
                                aria-label="Power and Thermal Simulation"
                                onClick={() => {
                                    if (simOpen) {
                                        setInspectorOpen(false);
                                    } else {
                                        setInspectorTab('sim');
                                        if (!pcbSimResult && !pcbSimLoading) {
                                            void runPcbPowerThermalSim();
                                        }
                                    }
                                }}
                                className={`w-7 h-7 ${!simOpen ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">bolt</span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="compare-3d-pcb"
                                tooltip={compare3dOpen ? "Exit 3D / PCB Compare" : "Compare 3D Top View & PCB Layer"}
                                active={compare3dOpen}
                                activeTone="blue"
                                aria-label="Compare 3D and PCB Layer"
                                onClick={() => {
                                    if (compare3dOpen) {
                                        exitCompare3d();
                                    } else {
                                        enterCompare3d();
                                    }
                                }}
                                className={`w-7 h-7 ${!compare3dOpen ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">compare</span>
                            </GlidingDockButton>
                        </GlidingDock>
                    </WorkspaceBottomDock>
                </>
            )}
        </div>
    );
});

Pcb3DViewer.displayName = 'Pcb3DViewer';
