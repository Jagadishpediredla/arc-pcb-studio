import * as THREE from 'three';
import {
  McadDisplayMode,
  McadModelStats,
  McadPartMeta,
  updateMcadHoverVisualState,
} from './mcadMeshBatcher';
import { SnapFeatureType } from './mcadCadLoader';
import {
  finalizeMeasure,
  pickVisibleCadPart,
  setMeasureStartPoint,
  updateMeasureRubberband,
} from './mcadSceneSetup';

export interface ViewportInteractionRefs {
  dom: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  snapDot: THREE.Mesh;
  measureGroup: THREE.Group;
  getActiveCamera: () => THREE.Camera;
  getStats: () => McadModelStats | null;
  getState: () => {
    measureActive: boolean;
    displayMode: McadDisplayMode;
    selectedPartId: string | null;
    spotlightActive: boolean;
    navMode?: 'rotate' | 'pan';
  };
  getCallbacks: () => {
    onSelectPart?: (part: McadPartMeta | null) => void;
    onHoverPart?: (hover: { part: McadPartMeta; x: number; y: number } | null) => void;
    onMeasureResult?: (result: {
      distanceMm: number;
      dx: number;
      dy: number;
      dz: number;
      isLive?: boolean;
      snapType?: SnapFeatureType;
    } | null) => void;
  };
  measurePointsRef: React.MutableRefObject<THREE.Vector3[]>;
  hoveredPartIdRef: React.MutableRefObject<string | null>;
  clearTransition: () => void;
  setUserDragging: (dragging: boolean) => void;
  requestRender: (interactive?: boolean) => void;
  scheduleSettled: () => void;
}

export function attachMcadViewportInteractions(refs: ViewportInteractionRefs): () => void {
  const { dom, renderer, snapDot, measureGroup } = refs;
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();

  let disposed = false;
  let hoverRafId = 0;
  let pendingHoverEvent: PointerEvent | null = null;
  let pointerDownInfo: { x: number; y: number; button: number } | null = null;

  const onPointerDown = (e: PointerEvent) => {
    pointerDownInfo = { x: e.clientX, y: e.clientY, button: e.button };
    refs.clearTransition();
    const st = refs.getState();
    const prevHover = refs.hoveredPartIdRef.current;
    if (prevHover !== null) {
      refs.hoveredPartIdRef.current = null;
      updateMcadHoverVisualState(refs.getStats(), prevHover, null, st.displayMode, st.selectedPartId, st.spotlightActive);
      refs.getCallbacks().onHoverPart?.(null);
    }
    refs.requestRender(true);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.buttons !== 0) {
      if (snapDot.visible) snapDot.visible = false;
      const stDrag = refs.getState();
      dom.style.cursor = stDrag.navMode === 'pan' ? 'move' : 'grabbing';
      if (refs.hoveredPartIdRef.current !== null) {
        const prev = refs.hoveredPartIdRef.current;
        refs.hoveredPartIdRef.current = null;
        updateMcadHoverVisualState(refs.getStats(), prev, null, stDrag.displayMode, stDrag.selectedPartId, stDrag.spotlightActive);
        refs.getCallbacks().onHoverPart?.(null);
      }
      return;
    }

    pendingHoverEvent = e;
    if (hoverRafId) return;
    hoverRafId = requestAnimationFrame(() => {
      hoverRafId = 0;
      if (disposed || !pendingHoverEvent) return;
      const ev = pendingHoverEvent;
      pendingHoverEvent = null;

      const cam = refs.getActiveCamera();
      const stats = refs.getStats();
      const st = refs.getState();
      const idleCursor = st.navMode === 'pan' ? 'move' : 'grab';
      const picked = pickVisibleCadPart(ev, dom, cam, raycaster, mouse, stats, renderer.clippingPlanes, st.measureActive);

      if (st.measureActive) {
        if (refs.hoveredPartIdRef.current !== null) {
          refs.hoveredPartIdRef.current = null;
          refs.getCallbacks().onHoverPart?.(null);
        }
        if (picked) {
          const snapDotColor =
            picked.snapType === 'vertex'
              ? 0x10b981
              : picked.snapType === 'midpoint'
                ? 0xf59e0b
                : 0x38bdf8;
          (snapDot.material as THREE.MeshBasicMaterial).color.setHex(snapDotColor);
          snapDot.scale.setScalar(Math.max(picked.stats.assemblySize.length() * 0.008, 0.7));
          snapDot.position.copy(picked.snappedPoint);
          snapDot.visible = true;
          dom.style.cursor = 'crosshair';

          if (refs.measurePointsRef.current.length === 1) {
            const pA = refs.measurePointsRef.current[0]!;
            const pHover = picked.snappedPoint;
            updateMeasureRubberband(measureGroup, picked.stats, pA, pHover, cam);
            refs.getCallbacks().onMeasureResult?.({
              distanceMm: Math.round(pA.distanceTo(pHover) * 100) / 100,
              dx: Math.round((pHover.x - pA.x) * 100) / 100,
              dy: Math.round((pHover.y - pA.y) * 100) / 100,
              dz: Math.round((pHover.z - pA.z) * 100) / 100,
              isLive: true,
              snapType: picked.snapType,
            });
          }
        } else {
          snapDot.visible = false;
          dom.style.cursor = refs.measurePointsRef.current.length === 1 ? 'crosshair' : idleCursor;
        }
        refs.requestRender(false);
        return;
      }

      if (snapDot.visible) snapDot.visible = false;
      const hitPartId = picked?.hit.object?.userData?.mcadPartId || null;
      const prevHover = refs.hoveredPartIdRef.current;
      if (hitPartId !== prevHover) {
        refs.hoveredPartIdRef.current = hitPartId;
        dom.style.cursor = hitPartId ? 'pointer' : idleCursor;
        updateMcadHoverVisualState(stats, prevHover, hitPartId, st.displayMode, st.selectedPartId, st.spotlightActive);
        if (hitPartId) {
          const part = stats?.parts.get(hitPartId) || null;
          if (part) {
            const rect = dom.getBoundingClientRect();
            refs.getCallbacks().onHoverPart?.({
              part,
              x: ev.clientX - rect.left + 14,
              y: ev.clientY - rect.top + 14,
            });
          }
        } else {
          refs.getCallbacks().onHoverPart?.(null);
        }
        refs.requestRender(false);
      }
    });
  };

  const onPointerUp = (e: PointerEvent) => {
    const down = pointerDownInfo;
    pointerDownInfo = null;
    if (!down || down.button !== 0 || e.button !== 0 || e.detail > 1) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;

    const cam = refs.getActiveCamera();
    const st = refs.getState();
    const picked = pickVisibleCadPart(e, dom, cam, raycaster, mouse, refs.getStats(), renderer.clippingPlanes, st.measureActive);

    if (st.measureActive) {
      if (picked) {
        if (refs.measurePointsRef.current.length === 0 || refs.measurePointsRef.current.length >= 2) {
          const pA = picked.snappedPoint.clone();
          refs.measurePointsRef.current = [pA];
          setMeasureStartPoint(measureGroup, picked.stats, pA);
          refs.getCallbacks().onMeasureResult?.(null);
          refs.requestRender(false);
        } else if (refs.measurePointsRef.current.length === 1) {
          const pA = refs.measurePointsRef.current[0]!;
          const pB = picked.snappedPoint.clone();
          refs.measurePointsRef.current = [pA, pB];
          const outcome = finalizeMeasure(measureGroup, picked.stats, pA, pB, cam);
          refs.getCallbacks().onMeasureResult?.({
            ...outcome,
            isLive: false,
            snapType: picked.snapType,
          });
          refs.requestRender(false);
        }
      }
      return;
    }

    const partId = picked?.hit.object?.userData?.mcadPartId;
    refs.getCallbacks().onSelectPart?.(partId ? picked?.stats.parts.get(partId) || null : null);
    refs.requestRender(false);
  };

  const onPointerLeave = () => {
    pointerDownInfo = null;
    refs.setUserDragging(false);
    refs.scheduleSettled();
    const st = refs.getState();
    const prevHover = refs.hoveredPartIdRef.current;
    if (prevHover !== null) {
      refs.hoveredPartIdRef.current = null;
      updateMcadHoverVisualState(refs.getStats(), prevHover, null, st.displayMode, st.selectedPartId, st.spotlightActive);
      refs.requestRender(false);
      refs.getCallbacks().onHoverPart?.(null);
    }
  };

  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointerleave', onPointerLeave);

  return () => {
    disposed = true;
    if (hoverRafId) cancelAnimationFrame(hoverRafId);
    dom.removeEventListener('pointerdown', onPointerDown);
    dom.removeEventListener('pointermove', onPointerMove);
    dom.removeEventListener('pointerup', onPointerUp);
    dom.removeEventListener('pointerleave', onPointerLeave);
  };
}
