import * as THREE from 'three';
import { computePcbSeatingTransform } from './mcadCoAssemblyOverlay';
import {
  applyCadCursorAnchoredZoom,
  attachCad3dNavigation,
  Cad3dOrbitControlsLike,
  orbitCadCameraByScreenDelta,
} from '../../utils/cad3dNavigation';

export interface CameraTransitionState {
  active: boolean;
  startTime: number;
  durationMs: number;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  isFlipSide?: boolean;
  arcDir?: THREE.Vector3;
  dist?: number;
}

export function installPointerCaptureGuards(): void {
  if (typeof Element !== 'undefined' && Element.prototype.setPointerCapture) {
    const origSet = Element.prototype.setPointerCapture;
    if (!(origSet as any).__arcGuarded) {
      const guarded = function (this: Element, pointerId: number) {
        try {
          return origSet.call(this, pointerId);
        } catch {}
      };
      (guarded as any).__arcGuarded = true;
      Element.prototype.setPointerCapture = guarded;
    }
  }
  if (typeof Element !== 'undefined' && Element.prototype.releasePointerCapture) {
    const origRel = Element.prototype.releasePointerCapture;
    if (!(origRel as any).__arcGuarded) {
      const guarded = function (this: Element, pointerId: number) {
        try {
          return origRel.call(this, pointerId);
        } catch {}
      };
      (guarded as any).__arcGuarded = true;
      Element.prototype.releasePointerCapture = guarded;
    }
  }
}

export function createCameraTransition(
  currentTarget: THREE.Vector3,
  currentPos: THREE.Vector3,
  targetEnd: THREE.Vector3,
  posEnd: THREE.Vector3,
  durationMs: number
): CameraTransitionState {
  const startTarget = currentTarget.clone();
  const startPos = currentPos.clone();
  const endTarget = targetEnd.clone();
  const endPos = posEnd.clone();

  const startOffset = startPos.clone().sub(startTarget);
  const endOffset = endPos.clone().sub(endTarget);
  const isFlipSide =
    startOffset.y * endOffset.y < 0 ||
    startOffset.dot(endOffset) < -0.65 * startOffset.length() * endOffset.length();

  let arcDir: THREE.Vector3 | undefined;
  if (isFlipSide) {
    const hx = (startOffset.x + endOffset.x) * 0.5;
    const hz = (startOffset.z + endOffset.z) * 0.5;
    const hLen = Math.hypot(hx, hz);
    arcDir =
      hLen > 1e-3
        ? new THREE.Vector3(hx / hLen, 0, hz / hLen)
        : new THREE.Vector3(1, 0, 0);
  }

  return {
    active: true,
    startTime: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    durationMs,
    startTarget,
    endTarget,
    startPos,
    endPos,
    isFlipSide,
    arcDir,
    dist: Math.max(endOffset.length(), 1e-4),
  };
}

export function stepCameraTransition(
  tr: CameraTransitionState,
  camera: THREE.Camera,
  target: THREE.Vector3
): boolean {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const rawT = Math.min(1, Math.max(0, (now - tr.startTime) / Math.max(tr.durationMs, 1)));
  const ease = 1 - Math.pow(1 - rawT, 3);

  target.lerpVectors(tr.startTarget, tr.endTarget, ease);

  const startOffset = tr.startPos.clone().sub(tr.startTarget);
  const endOffset = tr.endPos.clone().sub(tr.endTarget);
  const curOffset = new THREE.Vector3().lerpVectors(startOffset, endOffset, ease);
  const startDist = startOffset.length();
  const endDist = endOffset.length();
  const curDist = startDist + (endDist - startDist) * ease;

  if (tr.isFlipSide && tr.arcDir && tr.dist) {
    const bulge = Math.sin(ease * Math.PI) * tr.dist * 0.45;
    curOffset.addScaledVector(tr.arcDir, bulge);
    curOffset.setLength(curDist);
  } else if (curOffset.lengthSq() > 1e-6) {
    curOffset.setLength(curDist);
  }

  camera.position.copy(target).add(curOffset);
  camera.lookAt(target);
  return rawT >= 1;
}

export function syncOrthoFrustumToPerspective(
  perspCam: THREE.PerspectiveCamera,
  orthoCam: THREE.OrthographicCamera,
  target: THREE.Vector3,
  width: number,
  height: number
): void {
  const aspect = Math.max(width, 1) / Math.max(height, 1);
  const dist = Math.max(perspCam.position.distanceTo(target), 1);
  const halfH = dist * Math.tan((perspCam.fov * Math.PI) / 360);
  const halfW = halfH * aspect;

  orthoCam.left = -halfW;
  orthoCam.right = halfW;
  orthoCam.top = halfH;
  orthoCam.bottom = -halfH;
  orthoCam.near = -Math.max(dist * 4, 1500);
  orthoCam.far = Math.max(dist * 6, 4000);
  orthoCam.zoom = 1;
  orthoCam.position.copy(perspCam.position);
  orthoCam.up.copy(perspCam.up);
  orthoCam.lookAt(target);
  orthoCam.updateProjectionMatrix();
}

export function applyCursorAnchoredZoom(params: {
  camera: THREE.Camera;
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  distanceScale: number;
  anchorX?: number;
  anchorY?: number;
  viewportW?: number;
  viewportH?: number;
}): boolean {
  return applyCadCursorAnchoredZoom(params);
}

export function orbitCameraAroundTarget(
  camera: THREE.Camera,
  target: THREE.Vector3,
  dxPx: number,
  dyPx: number,
  viewportHeight: number
): void {
  orbitCadCameraByScreenDelta(camera, target, dxPx, dyPx, viewportHeight);
}

export function frameCamerasToAssembly(params: {
  box: THREE.Box3;
  pos: THREE.Vector3;
  center: THREE.Vector3;
  perspCam: THREE.PerspectiveCamera | null;
  orthoCam: THREE.OrthographicCamera | null;
  target: THREE.Vector3;
  controlsMinMax: { minDistance: number; maxDistance: number; update: () => void } | null;
  container: HTMLDivElement | null;
}): void {
  const { box, pos, center, perspCam, orthoCam, target, controlsMinMax, container } = params;
  if (!perspCam || !controlsMinMax) return;
  const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 10);
  perspCam.near = Math.max(radius * 0.002, 0.1);
  perspCam.far = Math.max(radius * 50, 3000);
  perspCam.updateProjectionMatrix();
  perspCam.position.copy(pos);
  target.copy(center);
  controlsMinMax.maxDistance = Math.max(radius * 25, 3000);
  controlsMinMax.minDistance = Math.max(radius * 0.02, 0.5);
  perspCam.lookAt(target);
  if (orthoCam && container) {
    syncOrthoFrustumToPerspective(
      perspCam,
      orthoCam,
      target,
      container.clientWidth,
      container.clientHeight
    );
  }
  controlsMinMax.update();
}

export function attachMcadControlsZoom(params: {
  dom: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  target: THREE.Vector3;
  controls: Cad3dOrbitControlsLike;
  getNavMode?: () => import('../../utils/cad3dNavigation').Cad3dNavMode;
  clearTransition: () => void;
  requestRender: (interactive?: boolean) => void;
  onSyncCamera?: (camera: THREE.Camera) => void;
}): () => void {
  return attachCad3dNavigation({
    dom: params.dom,
    getCamera: params.getCamera,
    controls: params.controls,
    getNavMode: params.getNavMode,
    clearTransition: params.clearTransition,
    requestRender: params.requestRender,
    onSyncCamera: params.onSyncCamera,
  });
}

export function switchMcadProjectionCamera(params: {
  projectionMode: 'perspective' | 'orthographic';
  perspCam: THREE.PerspectiveCamera;
  orthoCam: THREE.OrthographicCamera;
  activeCamera: THREE.Camera | null;
  controls: { target: THREE.Vector3; update: () => void };
  width: number;
  height: number;
}): THREE.Camera | null {
  const { projectionMode, perspCam, orthoCam, activeCamera, controls, width, height } = params;
  if (projectionMode === 'orthographic' && activeCamera !== orthoCam) {
    syncOrthoFrustumToPerspective(perspCam, orthoCam, controls.target, width, height);
    (controls as any).object = orthoCam;
    return orthoCam;
  }
  if (projectionMode === 'perspective' && activeCamera !== perspCam) {
    const dir = orthoCam.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.65, 0.72, 0.65);
    dir.normalize();
    const visH = Math.abs(orthoCam.top - orthoCam.bottom) / Math.max(orthoCam.zoom, 1e-4);
    const halfFovRad = ((perspCam.fov || 42) * Math.PI) / 360;
    const equivDist = Math.max((visH * 0.5) / Math.max(Math.tan(halfFovRad), 1e-4), 1);
    perspCam.position.copy(controls.target).addScaledVector(dir, equivDist);
    perspCam.up.copy(orthoCam.up);
    perspCam.lookAt(controls.target);
    perspCam.updateProjectionMatrix();
    (controls as any).object = perspCam;
    return perspCam;
  }
  return null;
}

export function syncLoadedMcadScene(params: {
  stats: import('./mcadMeshBatcher').McadModelStats;
  grid: THREE.GridHelper | null;
  perspCam: THREE.PerspectiveCamera | null;
  orthoCam: THREE.OrthographicCamera | null;
  activeCam: THREE.Camera | null;
  controls: { target: THREE.Vector3; minDistance: number; maxDistance: number; update: () => void } | null;
  container: HTMLDivElement | null;
  renderer: THREE.WebGLRenderer | null;
  scene: THREE.Scene;
  isSoftwareGl: boolean;
  isoPose: { pos: THREE.Vector3; center: THREE.Vector3 };
  cubeSync?: ((camera: THREE.Camera) => void) | null;
  cubeEl?: HTMLDivElement | null;
  syncCubeMatrix: (el: HTMLDivElement | null | undefined, camera: THREE.Camera) => void;
}) {
  const {
    stats, grid, perspCam, orthoCam, activeCam, controls, container,
    renderer, scene, isSoftwareGl, isoPose, cubeSync, cubeEl, syncCubeMatrix,
  } = params;
  if (grid) {
    grid.position.set(
      stats.assemblyCenter.x,
      stats.assemblyBox.min.y - Math.max(stats.assemblySize.y * 0.04, 2),
      stats.assemblyCenter.z
    );
    grid.scale.setScalar(Math.max(0.5, Math.max(stats.assemblySize.x, stats.assemblySize.z, 80) / 180));
  }
  frameCamerasToAssembly({
    box: stats.assemblyBox,
    pos: isoPose.pos,
    center: isoPose.center,
    perspCam,
    orthoCam,
    target: controls?.target || new THREE.Vector3(),
    controlsMinMax: controls,
    container,
  });
  const cam = activeCam || perspCam;
  if (renderer && cam) {
    if (!isSoftwareGl) {
      try { renderer.compile(scene, cam); } catch {}
    }
    renderer.render(scene, cam);
    cubeSync?.(cam);
    syncCubeMatrix(cubeEl, cam);
  }
}

export function resizeMcadCamerasAndRenderer(
  perspCam: THREE.PerspectiveCamera,
  orthoCam: THREE.OrthographicCamera,
  activeCamera: THREE.Camera | null,
  renderer: THREE.WebGLRenderer,
  nw: number,
  nh: number
): void {
  perspCam.aspect = nw / nh;
  perspCam.updateProjectionMatrix();
  if (activeCamera === orthoCam) {
    const halfH = Math.abs(orthoCam.top - orthoCam.bottom) * 0.5;
    orthoCam.left = -halfH * (nw / nh);
    orthoCam.right = halfH * (nw / nh);
    orthoCam.updateProjectionMatrix();
  }
  renderer.setSize(nw, nh);
}

export function seatReferencePcbObject(
  pcbTree: THREE.Object3D,
  encBox: THREE.Box3 | null | undefined
): void {
  if (!encBox || encBox.isEmpty()) return;
  const pcbBox = new THREE.Box3().setFromObject(pcbTree);
  if (pcbBox.isEmpty()) return;
  const seat = computePcbSeatingTransform({
    pcbBboxMinMm: [pcbBox.min.x, pcbBox.min.z, pcbBox.min.y],
    pcbBboxMaxMm: [pcbBox.max.x, pcbBox.max.z, pcbBox.max.y],
    wallBottomMm: encBox.min.y + 2.0,
    standoffHeightMm: 4.0,
    viewportIsYUp: true,
  });
  const encCenter = new THREE.Vector3();
  encBox.getCenter(encCenter);
  pcbTree.position.set(encCenter.x + seat.viewportPositionMm[0], encBox.min.y + 6.0, encCenter.z);
  pcbTree.updateMatrixWorld(true);
}
