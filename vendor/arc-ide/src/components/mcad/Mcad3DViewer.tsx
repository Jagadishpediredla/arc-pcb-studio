import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  computeCadCameraPose, computeCadCameraPoseFromVector, createStarterEnclosure,
  getMcadViewportState, INTERACTIVE_DPR, isSoftwareGl, loadCadAssetTree,
  saveMcadViewportState, SETTLED_DPR, SnapFeatureType,
} from './mcadCadLoader';
import {
  applyMcadVisualState, disposeObject3D, indexMcadModel,
  McadDisplayMode, McadModelStats, McadPartMeta,
} from './mcadMeshBatcher';
import {
  buildMcadStudioScene, clearMeasureOverlayGroup, syncViewCubeCssMatrix,
  updateExplodeGuideLines, updateSectionPlaneGuide,
} from './mcadSceneSetup';
import {
  attachMcadControlsZoom, CameraTransitionState, createCameraTransition, installPointerCaptureGuards,
  orbitCameraAroundTarget, resizeMcadCamerasAndRenderer, seatReferencePcbObject, stepCameraTransition,
  switchMcadProjectionCamera, syncLoadedMcadScene,
} from './mcadViewportControllers';
import { attachMcadViewportInteractions } from './mcadViewportInteractions';
import { McadViewportStatusOverlay } from './McadSelectedPartBar';
import { attachMcadCaptureRuntime } from './mcadCaptureRuntime';
import { getRecommendedCadRendererFlags, installWebgl3dTexturePixelStoreGuard } from './mcadStencilSectionCap';
import { applyCad3dNavMode, Cad3dNavMode } from '../../utils/cad3dNavigation';

installPointerCaptureGuards();

export type CameraPreset = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';
export type ClippingPlaneAxis = 'none' | 'x' | 'y' | 'z';
export type McadProjectionMode = 'perspective' | 'orthographic';

export interface McadMeasureOutput {
  distanceMm: number; dx: number; dy: number; dz: number; isLive?: boolean; snapType?: SnapFeatureType;
}

export interface Mcad3DViewerProps {
  isActive?: boolean;
  modelUrl?: string | null; referencePcbUrl?: string | null; showReferencePcb?: boolean; explodedPercent?: number; explodeGuidesEnabled?: boolean;
  displayMode?: McadDisplayMode; projectionMode?: McadProjectionMode; navMode?: Cad3dNavMode;
  turntableActive?: boolean; showStage?: boolean; clippingAxis?: ClippingPlaneAxis;
  clippingOffset?: number; clippingInverted?: boolean; measureActive?: boolean; measureClearNonce?: number;
  hiddenPartIds?: Set<string>; selectedPartId?: string | null; spotlightActive?: boolean;
  focusPartTrigger?: { partId: string; nonce: number } | null;
  cameraPresetTrigger?: { preset: CameraPreset; direction?: [number, number, number]; nonce: number } | null;
  cubeTransformRef?: React.MutableRefObject<HTMLDivElement | null>;
  cubeSyncRef?: React.MutableRefObject<((camera: THREE.Camera) => void) | null>;
  orbitDeltaHandlerRef?: React.MutableRefObject<((dxPx: number, dyPx: number) => void) | null>;
  modelStatsRefOut?: React.MutableRefObject<McadModelStats | null>;
  onSelectPart?: (part: McadPartMeta | null) => void;
  onHoverPart?: (hover: { part: McadPartMeta; x: number; y: number } | null) => void;
  onMeasureResult?: (result: McadMeasureOutput | null) => void;
  onModelLoaded?: (stats: {
    parts: McadPartMeta[]; dimensions: { x: number; y: number; z: number };
    boxMin: [number, number, number]; boxMax: [number, number, number]; isStarter: boolean;
  }) => void;
  onRequestStarter?: () => void;
}

export const Mcad3DViewer: React.FC<Mcad3DViewerProps> = ({
  isActive = true,
  modelUrl, referencePcbUrl = null, showReferencePcb = false, explodedPercent = 0, explodeGuidesEnabled = true, displayMode = 'shaded-edges',
  projectionMode = 'perspective', navMode = 'rotate', turntableActive = false, showStage = true, clippingAxis = 'none',
  clippingOffset = 0, clippingInverted = false, measureActive = false, measureClearNonce = 0,
  hiddenPartIds, selectedPartId = null, spotlightActive = false, focusPartTrigger,
  cameraPresetTrigger, cubeTransformRef, cubeSyncRef, orbitDeltaHandlerRef, modelStatsRefOut,
  onSelectPart, onHoverPart, onMeasureResult, onModelLoaded, onRequestStarter,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const activeCameraRef = useRef<THREE.Camera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const refPcbGroupRef = useRef<THREE.Object3D | null>(null);
  const sectionGuideRef = useRef<THREE.Mesh | null>(null);
  const explodeGuideRef = useRef<THREE.Group | null>(null);
  const modelStatsRef = useRef<McadModelStats | null>(null);
  const measurePointsRef = useRef<THREE.Vector3[]>([]);
  const measureGroupRef = useRef<THREE.Group | null>(null);
  const snapDotRef = useRef<THREE.Mesh | null>(null);
  const hoveredPartIdRef = useRef<string | null>(null);
  const transitionRef = useRef<CameraTransitionState | null>(null);
  const explodeTargetRef = useRef(0);
  const explodeCurrentRef = useRef(0);
  const requestRenderRef = useRef<(interactive?: boolean) => void>(() => {});
  const pauseLoopRef = useRef<() => void>(() => {});
  const syncViewportSizeRef = useRef<() => void>(() => {});
  const lastValidSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const modelKeyRef = useRef<string>(modelUrl || '__starter__');
  modelKeyRef.current = modelUrl || '__starter__';
  const modelLoadGenRef = useRef(0);
  const refPcbLoadGenRef = useRef(0);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const stateRefs = useRef({
    measureActive, explodeGuidesEnabled, displayMode, projectionMode, navMode, turntableActive,
    selectedPartId, spotlightActive, clippingAxis, clippingOffset, clippingInverted,
  });
  stateRefs.current = {
    measureActive, explodeGuidesEnabled, displayMode, projectionMode, navMode, turntableActive,
    selectedPartId, spotlightActive, clippingAxis, clippingOffset, clippingInverted,
  };

  const cubeRefProp = useRef(cubeTransformRef);
  cubeRefProp.current = cubeTransformRef;
  const cubeSyncRefProp = useRef(cubeSyncRef);
  cubeSyncRefProp.current = cubeSyncRef;
  const orbitDeltaHandlerProp = useRef(orbitDeltaHandlerRef);
  orbitDeltaHandlerProp.current = orbitDeltaHandlerRef;
  const statsOutRef = useRef(modelStatsRefOut);
  statsOutRef.current = modelStatsRefOut;
  const callbacksRef = useRef({ onSelectPart, onHoverPart, onMeasureResult, onModelLoaded });
  callbacksRef.current = { onSelectPart, onHoverPart, onMeasureResult, onModelLoaded };

  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('Loading CAD Model...');
  const [loadError, setLoadError] = useState<string | null>(null);
  const animateCameraTo = useCallback((targetEnd: THREE.Vector3, posEnd: THREE.Vector3, durationMs = 420) => {
    const cam = activeCameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    if (durationMs <= 0 || (ctrl.target.distanceToSquared(targetEnd) < 1e-8 && cam.position.distanceToSquared(posEnd) < 1e-8)) {
      transitionRef.current = null;
      ctrl.target.copy(targetEnd);
      cam.position.copy(posEnd);
      cam.lookAt(ctrl.target);
      ctrl.update();
      requestRenderRef.current?.(false);
      return;
    }
    transitionRef.current = createCameraTransition(ctrl.target, cam.position, targetEnd, posEnd, durationMs);
    requestRenderRef.current?.(true);
  }, []);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 240);
    lastValidSizeRef.current = { w: width, h: height };
    const perspCam = new THREE.PerspectiveCamera(42, width / height, 0.2, 5000);
    perspCam.position.set(65, 72, 65);
    perspCameraRef.current = perspCam;

    const orthoCam = new THREE.OrthographicCamera(-60, 60, 45, -45, -2000, 5000);
    orthoCam.position.copy(perspCam.position);
    orthoCameraRef.current = orthoCam;
    activeCameraRef.current = perspCam;

    const renderer = new THREE.WebGLRenderer(getRecommendedCadRendererFlags(isSoftwareGl));
    installWebgl3dTexturePixelStoreGuard(renderer);
    renderer.setSize(width, height);
    renderer.setPixelRatio(SETTLED_DPR);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = false;
    renderer.localClippingEnabled = true;
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const rig = buildMcadStudioScene(renderer);
    sceneRef.current = rig.scene;
    gridRef.current = rig.grid;
    sectionGuideRef.current = rig.sectionGuide;
    explodeGuideRef.current = rig.explodeGuideGroup;
    measureGroupRef.current = rig.measureGroup;
    snapDotRef.current = rig.snapDot;

    const dom = renderer.domElement;
    dom.style.touchAction = 'none';
    const controls = new OrbitControls(perspCam, dom);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.22;
    controls.zoomToCursor = true;
    controls.screenSpacePanning = true;
    controls.zoomSpeed = 1.25;
    controls.rotateSpeed = 0.9;
    controls.panSpeed = 0.95;
    controlsRef.current = controls;

    let disposed = false;
    const detachCaptureBridge = attachMcadCaptureRuntime({
      getRenderer: () => rendererRef.current,
      getScene: () => sceneRef.current,
      getCamera: () => activeCameraRef.current,
      getControls: () => controlsRef.current,
      getStats: () => modelStatsRef.current,
      getSectionGuide: () => sectionGuideRef.current,
      getExplodeGuide: () => explodeGuideRef.current,
      getCurrentState: () => ({
        displayMode: stateRefs.current.displayMode,
        selectedPartId: stateRefs.current.selectedPartId,
        spotlightActive: stateRefs.current.spotlightActive,
        clippingAxis: stateRefs.current.clippingAxis,
        clippingOffset: stateRefs.current.clippingOffset,
        clippingInverted: stateRefs.current.clippingInverted,
        explodeCurrent: explodeCurrentRef.current,
        explodeGuidesEnabled: stateRefs.current.explodeGuidesEnabled,
      }),
      onRestoreDone: () => requestRenderRef.current(false),
    });
    let rafId = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let inRenderTick = false;
    let needsRender = false;
    let userDragging = false;
    let currentAppliedDpr = SETTLED_DPR;

    const applyDprIfNeeded = (targetDpr: number) => {
      if (Math.abs(currentAppliedDpr - targetDpr) < 0.02) return;
      currentAppliedDpr = targetDpr;
      renderer.setPixelRatio(targetDpr);
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) renderer.setSize(w, h, false);
    };

    const renderTick = () => {
      rafId = 0;
      if (disposed || !isActiveRef.current) return;
      inRenderTick = true;
      try {
        const cam = activeCameraRef.current || perspCam;
        let continuous = false;

        const tr = transitionRef.current;
        if (tr && tr.active) {
          if (stepCameraTransition(tr, cam, controls.target)) {
            transitionRef.current = null;
            controls.update();
          } else continuous = true;
          needsRender = true;
        }

        if (!tr?.active && stateRefs.current.turntableActive && !userDragging) {
          orbitCameraAroundTarget(cam, controls.target, 1.35, 0, Math.max(container.clientHeight, 300));
          controls.update();
          continuous = true;
          needsRender = true;
        }

        const stats = modelStatsRef.current;
        if (stats && Math.abs(explodeCurrentRef.current - explodeTargetRef.current) > 0.001) {
          explodeCurrentRef.current += (explodeTargetRef.current - explodeCurrentRef.current) * 0.22;
          if (Math.abs(explodeCurrentRef.current - explodeTargetRef.current) < 0.002) explodeCurrentRef.current = explodeTargetRef.current;
          else continuous = true;
          const maxShift = Math.max(stats.assemblySize.y * 1.15, 36);
          stats.partList.forEach((meta) => {
            meta.mesh.position.copy(meta.basePosition).addScaledVector(meta.explodeVector, explodeCurrentRef.current * maxShift);
            meta.mesh.updateMatrix();
            meta.mesh.updateMatrixWorld(false);
          });
          updateExplodeGuideLines(rig.explodeGuideGroup, stats, explodeCurrentRef.current, stateRefs.current.explodeGuidesEnabled);
          needsRender = true;
        }

        const dampingMoved = !continuous && controls.update();
        if (continuous || dampingMoved || needsRender) {
          needsRender = false;
          renderer.render(rig.scene, cam);
          try {
            cubeSyncRefProp.current?.current?.(cam);
            syncViewCubeCssMatrix(cubeRefProp.current?.current, cam);
          } catch {}
        }
        if ((continuous || dampingMoved || needsRender) && !rafId) {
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
        applyDprIfNeeded(SETTLED_DPR);
        needsRender = true;
        if (!inRenderTick && !rafId) rafId = requestAnimationFrame(renderTick);
      }, 130);
    };

    const requestRender = (interactive = false) => {
      if (disposed || !isActiveRef.current) return;
      if (interactive) {
        applyDprIfNeeded(INTERACTIVE_DPR);
        scheduleSettledHighDpiFrame();
      } else {
        applyDprIfNeeded(SETTLED_DPR);
      }
      needsRender = true;
      if (!inRenderTick && !rafId) {
        rafId = requestAnimationFrame(renderTick);
      }
    };
    requestRenderRef.current = requestRender;

    const saveCurrentCameraPose = () => {
      const cam = activeCameraRef.current;
      if (!cam) return;
      saveMcadViewportState(modelKeyRef.current, {
        position: [cam.position.x, cam.position.y, cam.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        projectionMode: stateRefs.current.projectionMode,
        orthoZoom: orthoCam.zoom,
        savedAt: Date.now(),
      });
    };

    pauseLoopRef.current = () => {
      saveCurrentCameraPose();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
      needsRender = false;
    };

    syncViewportSizeRef.current = () => {
      if (disposed || !isActiveRef.current) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w < 2 || h < 2) return;
      const prev = lastValidSizeRef.current;
      if (Math.abs(w - prev.w) >= 1 || Math.abs(h - prev.h) >= 1) {
        lastValidSizeRef.current = { w, h };
        resizeMcadCamerasAndRenderer(perspCam, orthoCam, activeCameraRef.current, renderer, w, h);
      }
    };

    const onControlStart = () => { userDragging = true; transitionRef.current = null; requestRender(true); };
    const onControlChange = () => { if (!inRenderTick) requestRender(true); };
    const onControlEnd = () => { userDragging = false; saveCurrentCameraPose(); scheduleSettledHighDpiFrame(); };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);
    controls.addEventListener('end', onControlEnd);

    if (orbitDeltaHandlerProp.current) {
      orbitDeltaHandlerProp.current.current = (dxPx: number, dyPx: number) => {
        if (disposed) return;
        transitionRef.current = null;
        orbitCameraAroundTarget(activeCameraRef.current || perspCam, controls.target, dxPx, dyPx, Math.max(container.clientHeight, 240));
        controls.update();
        requestRender(true);
      };
    }

    const detachWheel = attachMcadControlsZoom({
      dom,
      getCamera: () => activeCameraRef.current || perspCam,
      target: controls.target,
      controls,
      getNavMode: () => stateRefs.current.navMode,
      clearTransition: () => { transitionRef.current = null; },
      requestRender,
      onSyncCamera: (cam) => {
        cubeSyncRefProp.current?.current?.(cam);
        syncViewCubeCssMatrix(cubeRefProp.current?.current, cam);
      },
    });

    const detachInteractions = attachMcadViewportInteractions({
      dom, renderer, snapDot: rig.snapDot, measureGroup: rig.measureGroup,
      getActiveCamera: () => activeCameraRef.current || perspCam,
      getStats: () => modelStatsRef.current, getState: () => stateRefs.current, getCallbacks: () => callbacksRef.current,
      measurePointsRef, hoveredPartIdRef, clearTransition: () => { transitionRef.current = null; },
      setUserDragging: (v) => { userDragging = v; }, requestRender, scheduleSettled: scheduleSettledHighDpiFrame,
    });

    const onContextLost = (e: Event) => { e.preventDefault(); if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } };
    const onContextRestored = () => requestRender(false);
    dom.addEventListener('webglcontextlost', onContextLost);
    dom.addEventListener('webglcontextrestored', onContextRestored);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || disposed) return;
      const nextW = entry.contentRect.width;
      const nextH = entry.contentRect.height;
      // Guard against hidden-tab / display:none 0x0 collapse so GPU backbuffer & aspect ratio stay intact
      if (nextW < 2 || nextH < 2 || !isActiveRef.current) return;
      const prev = lastValidSizeRef.current;
      if (Math.abs(nextW - prev.w) < 1 && Math.abs(nextH - prev.h) < 1) return;
      lastValidSizeRef.current = { w: nextW, h: nextH };
      resizeMcadCamerasAndRenderer(
        perspCam, orthoCam, activeCameraRef.current, renderer,
        nextW, nextH
      );
      requestRender(false);
    });
    ro.observe(container);
    requestRender(false);

    return () => {
      saveCurrentCameraPose();
      disposed = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
      ro.disconnect();
      detachWheel();
      detachInteractions();
      if (orbitDeltaHandlerProp.current) orbitDeltaHandlerProp.current.current = null;
      if (statsOutRef.current) statsOutRef.current.current = null;
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.removeEventListener('end', onControlEnd);
      controls.dispose();
      dom.removeEventListener('webglcontextlost', onContextLost);
      dom.removeEventListener('webglcontextrestored', onContextRestored);
      detachCaptureBridge();
      refPcbGroupRef.current = null;
      disposeObject3D(rig.scene);
      rig.envTarget.dispose();
      renderer.dispose();
      if (container.contains(dom)) container.removeChild(dom);
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let cancelled = false;
    const gen = ++refPcbLoadGenRef.current;
    const clearRefPcb = () => {
      if (!refPcbGroupRef.current) return;
      scene.remove(refPcbGroupRef.current);
      disposeObject3D(refPcbGroupRef.current);
      refPcbGroupRef.current = null;
    };
    if (!showReferencePcb || !referencePcbUrl) {
      clearRefPcb();
      requestRenderRef.current(false);
      return;
    }
    void (async () => {
      try {
        const pcbTree = await loadCadAssetTree(referencePcbUrl, () => {});
        if (cancelled || gen !== refPcbLoadGenRef.current || sceneRef.current !== scene) { disposeObject3D(pcbTree); return; }
        clearRefPcb();
        pcbTree.name = '__reference_pcb_overlay__';
        seatReferencePcbObject(pcbTree, modelStatsRef.current?.assemblyBox);
        scene.add(pcbTree);
        refPcbGroupRef.current = pcbTree;
        requestRenderRef.current(false);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [referencePcbUrl, showReferencePcb]);

  useEffect(() => {
    const perspCam = perspCameraRef.current;
    const orthoCam = orthoCameraRef.current;
    const ctrl = controlsRef.current;
    const container = containerRef.current;
    if (!perspCam || !orthoCam || !ctrl || !container) return;

    const nextCam = switchMcadProjectionCamera({
      projectionMode, perspCam, orthoCam, activeCamera: activeCameraRef.current,
      controls: ctrl, width: container.clientWidth, height: container.clientHeight,
    });
    if (nextCam) {
      activeCameraRef.current = nextCam;
      ctrl.update();
    }
    requestRenderRef.current(false);
  }, [projectionMode]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let cancelled = false;
    const gen = ++modelLoadGenRef.current;

    const mountRoot = (root: THREE.Object3D, isStarter: boolean) => {
      if (modelStatsRef.current?.group) {
        scene.remove(modelStatsRef.current.group);
        disposeObject3D(modelStatsRef.current.group);
        modelStatsRef.current = null;
      }

      const stats = indexMcadModel(root);
      modelStatsRef.current = stats;
      if (statsOutRef.current) statsOutRef.current.current = stats;

      explodeCurrentRef.current = explodeTargetRef.current;
      if (explodeCurrentRef.current > 0) {
        const maxShift = Math.max(stats.assemblySize.y * 1.15, 36);
        stats.partList.forEach((meta) => {
          meta.mesh.position.copy(meta.basePosition).addScaledVector(meta.explodeVector, explodeCurrentRef.current * maxShift);
          meta.mesh.updateMatrix();
          meta.mesh.updateMatrixWorld(false);
        });
      }
      updateExplodeGuideLines(explodeGuideRef.current, stats, explodeCurrentRef.current, stateRefs.current.explodeGuidesEnabled);
      scene.add(stats.group);
      if (refPcbGroupRef.current) seatReferencePcbObject(refPcbGroupRef.current, stats.assemblyBox);

      applyMcadVisualState(stats, stateRefs.current.displayMode, stateRefs.current.selectedPartId, null, stateRefs.current.spotlightActive);
      if (stateRefs.current.clippingAxis !== 'none' && rendererRef.current) {
        updateSectionPlaneGuide(rendererRef.current, sectionGuideRef.current, stats, stateRefs.current.clippingAxis, stateRefs.current.clippingOffset, stateRefs.current.clippingInverted);
      }

      syncLoadedMcadScene({
        stats, grid: gridRef.current, perspCam: perspCameraRef.current, orthoCam: orthoCameraRef.current,
        activeCam: activeCameraRef.current, controls: controlsRef.current, container: containerRef.current,
        renderer: rendererRef.current, scene, isSoftwareGl, isoPose: computeCadCameraPose('iso', stats.assemblyBox),
        cubeSync: cubeSyncRefProp.current?.current, cubeEl: cubeRefProp.current?.current, syncCubeMatrix: syncViewCubeCssMatrix,
      });

      const savedPose = getMcadViewportState(modelKeyRef.current);
      const cam = activeCameraRef.current;
      const ctrl = controlsRef.current;
      if (savedPose && cam && ctrl) {
        cam.position.set(savedPose.position[0], savedPose.position[1], savedPose.position[2]);
        ctrl.target.set(savedPose.target[0], savedPose.target[1], savedPose.target[2]);
        if (orthoCameraRef.current && savedPose.orthoZoom > 0) {
          orthoCameraRef.current.zoom = savedPose.orthoZoom;
          orthoCameraRef.current.updateProjectionMatrix();
        }
        cam.lookAt(ctrl.target);
        ctrl.update();
        try {
          cubeSyncRefProp.current?.current?.(cam);
          syncViewCubeCssMatrix(cubeRefProp.current?.current, cam);
        } catch {}
      }

      callbacksRef.current.onModelLoaded?.({
        parts: stats.partList,
        dimensions: { x: Math.round(stats.assemblySize.x * 10) / 10, y: Math.round(stats.assemblySize.y * 10) / 10, z: Math.round(stats.assemblySize.z * 10) / 10 },
        boxMin: [stats.assemblyBox.min.x, stats.assemblyBox.min.y, stats.assemblyBox.min.z],
        boxMax: [stats.assemblyBox.max.x, stats.assemblyBox.max.y, stats.assemblyBox.max.z],
        isStarter,
      });
      requestRenderRef.current(false);
    };

    const load = async () => {
      setLoadError(null);
      if (!modelUrl) { mountRoot(createStarterEnclosure(), true); return; }
      setIsLoading(true);
      setLoadingMessage('Loading CAD Geometry...');
      try {
        const tree = await loadCadAssetTree(modelUrl, setLoadingMessage);
        if (cancelled || gen !== modelLoadGenRef.current || sceneRef.current !== scene) {
          disposeObject3D(tree);
          return;
        }
        mountRoot(tree, false);
      } catch (err: any) {
        if (!cancelled && gen === modelLoadGenRef.current) {
          setLoadError(err?.message || 'Unable to load CAD model.');
        }
      } finally {
        if (!cancelled && gen === modelLoadGenRef.current) {
          setIsLoading(false);
        }
      }
    };

    void load();
    return () => { cancelled = true; };
  }, [modelUrl]);

  useEffect(() => {
    if (!cameraPresetTrigger) return;
    const box = modelStatsRef.current?.assemblyBox;
    const { pos, center } = cameraPresetTrigger.direction
      ? computeCadCameraPoseFromVector(new THREE.Vector3(...cameraPresetTrigger.direction), box)
      : computeCadCameraPose(cameraPresetTrigger.preset, box);
    animateCameraTo(center, pos, 420);
  }, [cameraPresetTrigger, animateCameraTo]);

  useEffect(() => {
    if (!focusPartTrigger) return;
    const part = modelStatsRef.current?.parts.get(focusPartTrigger.partId);
    if (!part) return;
    part.mesh.updateMatrixWorld(true);
    const { pos, center } = computeCadCameraPose('iso', new THREE.Box3().setFromObject(part.mesh));
    animateCameraTo(center, pos, 420);
  }, [focusPartTrigger, animateCameraTo]);

  useEffect(() => {
    if (isActive) {
      syncViewportSizeRef.current();
      requestRenderRef.current(false);
    } else {
      pauseLoopRef.current();
    }
  }, [isActive]);
  useEffect(() => { if (gridRef.current) { gridRef.current.visible = showStage; requestRenderRef.current(false); } }, [showStage]);
  useEffect(() => {
    explodeTargetRef.current = Math.max(0, Math.min(1, explodedPercent / 100));
    updateExplodeGuideLines(explodeGuideRef.current, modelStatsRef.current, explodeCurrentRef.current, explodeGuidesEnabled);
    requestRenderRef.current(true);
  }, [explodedPercent, explodeGuidesEnabled]);
  useEffect(() => { if (turntableActive) requestRenderRef.current(true); }, [turntableActive]);
  useEffect(() => {
    const stats = modelStatsRef.current;
    if (!stats) return;
    if (hiddenPartIds) {
      stats.partList.forEach((p) => { p.visible = !hiddenPartIds.has(p.id); p.mesh.visible = p.visible; });
      if (hoveredPartIdRef.current && hiddenPartIds.has(hoveredPartIdRef.current)) hoveredPartIdRef.current = null;
    }
    updateExplodeGuideLines(explodeGuideRef.current, stats, explodeCurrentRef.current, stateRefs.current.explodeGuidesEnabled);
    applyMcadVisualState(stats, displayMode, selectedPartId, hoveredPartIdRef.current, spotlightActive);
    requestRenderRef.current(false);
  }, [displayMode, selectedPartId, hiddenPartIds, spotlightActive]);
  useEffect(() => {
    if (!rendererRef.current) return;
    updateSectionPlaneGuide(rendererRef.current, sectionGuideRef.current, modelStatsRef.current, clippingAxis, clippingOffset, clippingInverted);
    requestRenderRef.current(false);
  }, [clippingAxis, clippingOffset, clippingInverted]);
  useEffect(() => {
    if (controlsRef.current) applyCad3dNavMode(controlsRef.current, navMode);
    if (rendererRef.current?.domElement && !stateRefs.current.measureActive) rendererRef.current.domElement.style.cursor = navMode === 'pan' ? 'move' : 'grab';
  }, [navMode]);
  useEffect(() => {
    if (!measureActive || measureClearNonce > 0) {
      clearMeasureOverlayGroup(measureGroupRef.current);
      measurePointsRef.current = [];
      if (snapDotRef.current) snapDotRef.current.visible = false;
      requestRenderRef.current(false);
    }
  }, [measureActive, measureClearNonce]);

  return (
    <div className="relative w-full h-full overflow-hidden select-none bg-panel">
      <div ref={containerRef} className={`w-full h-full ${navMode === 'pan' ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'}`} />
      <McadViewportStatusOverlay isLoading={isLoading} loadingMessage={loadingMessage} loadError={loadError} onRetryStarter={onRequestStarter ? () => { setLoadError(null); onRequestStarter(); } : undefined} />
    </div>
  );
};
