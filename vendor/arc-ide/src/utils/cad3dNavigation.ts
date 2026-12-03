import * as THREE from 'three';
import {
  classifyWheelInput,
  computeWheelZoomFactor,
  createWheelClassifierState,
} from '../components/ecad/useCanvasViewport';
import {
  applyCadCursorAnchoredZoom,
  Cad3dNavMode,
  Cad3dOrbitControlsLike,
  configureStandard3dOrbitControls,
  handleCad3dKeyDown,
  orbitCadCameraByScreenDelta,
  panCadCameraByScreenDelta,
  translateCadCameraDepthAndVertical,
} from './cad3dCameraMath';

export * from './cad3dCameraMath';

export interface AttachCad3dNavParams {
  dom: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  controls: Cad3dOrbitControlsLike;
  isLocked?: () => boolean;
  getNavMode?: () => Cad3dNavMode;
  canOrbit?: () => boolean;
  onUserNavigate?: (kind: 'zoom' | 'orbit' | 'pan' | 'move') => void;
  onRotateBlocked?: (reason: 'locked_side' | 'pan_mode') => void;
  clearTransition?: () => void;
  requestRender: (interactive?: boolean) => void;
  onSyncCamera?: (camera: THREE.Camera) => void;
}

/**
 * Unifies mouse, trackpad, WebKit pinch, and keyboard Z/Y/X/Orbit controls across all 3D viewers:
 * - Trackpad Pinch / Ctrl+Wheel / WebKit Gesture: Cursor-anchored Zoom
 * - Physical Mouse Wheel: Cursor-anchored Zoom (Shift+Wheel -> Pan, Alt+Wheel -> Move Y)
 * - Trackpad 2-Finger Scroll: Smooth 3D Orbit (Shift -> Pan X/Y, Alt -> Move Z/X) — NEVER zooms
 * - Left-drag: Orbit | Right-drag / Shift+Left-drag: Pan | Middle-drag: Dolly Z
 * - Keyboard (when canvas focused): W/S/Up/Down (Z), A/D/Left/Right (X), E/Q/PgUp/PgDn (Y), Shift+Arrows (Orbit)
 */
export function attachCad3dNavigation(params: AttachCad3dNavParams): () => void {
  const { dom, getCamera, controls, isLocked, getNavMode, canOrbit, onUserNavigate, onRotateBlocked, clearTransition, requestRender, onSyncCamera } = params;
  configureStandard3dOrbitControls(controls, getNavMode?.() ?? 'rotate');

  dom.style.touchAction = 'none';
  if (dom.tabIndex < 0) dom.tabIndex = 0;
  dom.style.outline = 'none';

  const classifierState = createWheelClassifierState();
  let lastGestureScale = 1;
  let trackpadAssistWindowStart = 0;
  let trackpadAssistTravel = 0;
  let trackpadAssistLastDx = 0;
  let trackpadAssistLastDy = 0;
  let trackpadAssistReversals = 0;

  const notifyAndRender = (kind: 'zoom' | 'orbit' | 'pan' | 'move', cam: THREE.Camera) => {
    controls.update();
    onUserNavigate?.(kind);
    onSyncCamera?.(cam);
    requestRender(true);
  };

  const onWheelCapture = (e: WheelEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (isLocked?.()) return;
    clearTransition?.();

    const cam = getCamera();
    const rect = dom.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const mode = classifyWheelInput(e, classifierState, nowMs);

    // 1. Pinch-to-Zoom (trackpad 2-finger pinch OR Ctrl/Cmd+Wheel) -> ALWAYS zoom anchored to cursor
    if (mode === 'pinch-zoom' || e.ctrlKey || e.metaKey) {
      const zoomFactor = computeWheelZoomFactor(e, 'pinch-zoom');
      if (
        applyCadCursorAnchoredZoom({
          camera: cam,
          target: controls.target,
          minDistance: controls.minDistance,
          maxDistance: controls.maxDistance,
          distanceScale: 1 / Math.max(zoomFactor, 1e-4),
          anchorX: px,
          anchorY: py,
          viewportW: rect.width,
          viewportH: rect.height,
        })
      ) {
        notifyAndRender('zoom', cam);
      }
      return;
    }

    // 2. Physical external mouse wheel click -> Zoom (unless Shift = Pan or Alt = World Y Move)
    if (mode === 'wheel-zoom') {
      if (e.shiftKey) {
        panCadCameraByScreenDelta(cam, controls.target, -e.deltaY, 0, Math.max(rect.height, 240));
        notifyAndRender('pan', cam);
        return;
      }
      if (e.altKey) {
        translateCadCameraDepthAndVertical(cam, controls.target, 0, 0, -e.deltaY * 0.45, Math.max(rect.height, 240));
        notifyAndRender('move', cam);
        return;
      }
      const zoomFactor = computeWheelZoomFactor(e, 'wheel-zoom');
      if (
        applyCadCursorAnchoredZoom({
          camera: cam,
          target: controls.target,
          minDistance: controls.minDistance,
          maxDistance: controls.maxDistance,
          distanceScale: 1 / Math.max(zoomFactor, 1e-4),
          anchorX: px,
          anchorY: py,
          viewportW: rect.width,
          viewportH: rect.height,
        })
      ) {
        notifyAndRender('zoom', cam);
      }
      return;
    }

    // 3. Trackpad 2-finger scroll -> NEVER zoom:
    //    - Shift + Alt + 2-finger: Move straight along World Y & horizontal X
    //    - Alt + 2-finger: Translate along Depth Z & horizontal X
    //    - Unmodified 2-finger follows active navMode ('rotate' -> Orbit, 'pan' -> Pan),
    //      while Shift flips between Pan and Orbit
    if (e.shiftKey && e.altKey) {
      translateCadCameraDepthAndVertical(
        cam,
        controls.target,
        -e.deltaX,
        0,
        -e.deltaY,
        Math.max(rect.height, 240)
      );
      notifyAndRender('move', cam);
      return;
    }
    if (e.altKey) {
      translateCadCameraDepthAndVertical(
        cam,
        controls.target,
        -e.deltaX,
        -e.deltaY,
        0,
        Math.max(rect.height, 240)
      );
      notifyAndRender('move', cam);
      return;
    }

    const activeNavMode = getNavMode?.() ?? 'rotate';
    const orbitAllowed = canOrbit ? canOrbit() : controls.enableRotate !== false;
    const shouldPan = !orbitAllowed || (activeNavMode === 'pan' ? !e.shiftKey : e.shiftKey);
    if (shouldPan) {
      panCadCameraByScreenDelta(cam, controls.target, -e.deltaX, -e.deltaY, Math.max(rect.height, 240));
      notifyAndRender('pan', cam);
      if (onRotateBlocked && (!orbitAllowed || (activeNavMode === 'pan' && !e.shiftKey))) {
        if (nowMs - trackpadAssistWindowStart > 900) {
          trackpadAssistWindowStart = nowMs;
          trackpadAssistTravel = 0;
          trackpadAssistLastDx = 0;
          trackpadAssistLastDy = 0;
          trackpadAssistReversals = 0;
        }
        const dx = e.deltaX || 0;
        const dy = e.deltaY || 0;
        trackpadAssistTravel += Math.hypot(dx, dy);
        if (
          (Math.abs(dx) > 4 && trackpadAssistLastDx !== 0 && Math.sign(dx) !== Math.sign(trackpadAssistLastDx)) ||
          (Math.abs(dy) > 4 && trackpadAssistLastDy !== 0 && Math.sign(dy) !== Math.sign(trackpadAssistLastDy))
        ) {
          trackpadAssistReversals += 1;
        }
        if (Math.abs(dx) > 4) trackpadAssistLastDx = dx;
        if (Math.abs(dy) > 4) trackpadAssistLastDy = dy;
        if (trackpadAssistReversals >= 1 || trackpadAssistTravel >= 65) {
          onRotateBlocked(!orbitAllowed ? 'locked_side' : 'pan_mode');
          trackpadAssistTravel = 0;
          trackpadAssistReversals = 0;
        }
      }
      return;
    }

    orbitCadCameraByScreenDelta(
      cam,
      controls.target,
      -e.deltaX * 0.85,
      -e.deltaY * 0.85,
      Math.max(rect.height, 240)
    );
    notifyAndRender('orbit', cam);
  };

  const onGestureStart = (e: Event) => {
    e.preventDefault();
    if (isLocked?.()) {
      e.stopImmediatePropagation();
      return;
    }
    clearTransition?.();
    const ge = e as unknown as { scale?: number };
    lastGestureScale = typeof ge.scale === 'number' && ge.scale > 0 ? ge.scale : 1;
  };

  const onGestureChange = (e: Event) => {
    e.preventDefault();
    if (isLocked?.()) {
      e.stopImmediatePropagation();
      return;
    }
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - classifierState.lastNativeWheelPinchMs < 50) return;

    const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
    const curScale = typeof ge.scale === 'number' && ge.scale > 0 ? ge.scale : 1;
    const zoomFactor = curScale / Math.max(lastGestureScale, 1e-4);
    lastGestureScale = curScale;

    const rect = dom.getBoundingClientRect();
    const px = typeof ge.clientX === 'number' ? ge.clientX - rect.left : rect.width / 2;
    const py = typeof ge.clientY === 'number' ? ge.clientY - rect.top : rect.height / 2;
    const cam = getCamera();
    if (
      applyCadCursorAnchoredZoom({
        camera: cam,
        target: controls.target,
        minDistance: controls.minDistance,
        maxDistance: controls.maxDistance,
        distanceScale: 1 / Math.max(zoomFactor, 1e-4),
        anchorX: px,
        anchorY: py,
        viewportW: rect.width,
        viewportH: rect.height,
      })
    ) {
      notifyAndRender('zoom', cam);
    }
  };

  const onGestureEnd = (e: Event) => {
    e.preventDefault();
    lastGestureScale = 1;
  };

  const onMouseDownGuard = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
    if (!isLocked?.() && typeof dom.focus === 'function') {
      try { dom.focus({ preventScroll: true }); } catch {}
    }
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  const onPointerMoveDragWake = (e: PointerEvent) => {
    if (e.buttons === 0 || isLocked?.() || controls.enabled === false) return;
    requestRender(true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isLocked?.()) return;
    if (e.shiftKey && canOrbit && !canOrbit()) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        onRotateBlocked?.('locked_side');
      }
      return;
    }
    const cam = getCamera();
    const rect = dom.getBoundingClientRect();
    if (
      handleCad3dKeyDown({
        event: e,
        camera: cam,
        controls,
        viewportH: rect.height || dom.clientHeight || 480,
      })
    ) {
      e.preventDefault();
      e.stopPropagation();
      clearTransition?.();
      onUserNavigate?.('move');
      onSyncCamera?.(cam);
      requestRender(true);
    }
  };

  dom.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
  dom.addEventListener('gesturestart', onGestureStart, { passive: false });
  dom.addEventListener('gesturechange', onGestureChange, { passive: false });
  dom.addEventListener('gestureend', onGestureEnd, { passive: false });
  dom.addEventListener('mousedown', onMouseDownGuard);
  dom.addEventListener('contextmenu', onContextMenu);
  dom.addEventListener('pointermove', onPointerMoveDragWake, { passive: true });
  dom.addEventListener('keydown', onKeyDown);

  return () => {
    dom.removeEventListener('wheel', onWheelCapture, { capture: true } as EventListenerOptions);
    dom.removeEventListener('gesturestart', onGestureStart);
    dom.removeEventListener('gesturechange', onGestureChange);
    dom.removeEventListener('gestureend', onGestureEnd);
    dom.removeEventListener('mousedown', onMouseDownGuard);
    dom.removeEventListener('contextmenu', onContextMenu);
    dom.removeEventListener('pointermove', onPointerMoveDragWake);
    dom.removeEventListener('keydown', onKeyDown);
  };
}
