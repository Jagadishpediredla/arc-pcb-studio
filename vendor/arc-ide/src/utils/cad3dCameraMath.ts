import * as THREE from 'three';

const _offset = new THREE.Vector3();
const _rayPoint = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _cursorWorld = new THREE.Vector3();
const _targetShift = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _worldDelta = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);

export interface Cad3dOrbitControlsLike {
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  enableDamping?: boolean;
  enableZoom?: boolean;
  enablePan?: boolean;
  enabled?: boolean;
  enableRotate?: boolean;
  minPolarAngle?: number;
  maxPolarAngle?: number;
  screenSpacePanning?: boolean;
  zoomToCursor?: boolean;
  mouseButtons?: {
    LEFT?: number;
    MIDDLE?: number;
    RIGHT?: number;
  };
  touches?: {
    ONE?: number;
    TWO?: number;
  };
  update: () => boolean | void;
}

export type Cad3dNavMode = 'rotate' | 'pan';

export function applyCad3dNavMode(controls: Cad3dOrbitControlsLike, mode: Cad3dNavMode): void {
  if (!controls.mouseButtons) {
    controls.mouseButtons = {};
  }
  controls.mouseButtons.LEFT = mode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
  controls.mouseButtons.RIGHT = mode === 'pan' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;

  if (!controls.touches) {
    controls.touches = {};
  }
  controls.touches.ONE = mode === 'pan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
}

export function configureStandard3dOrbitControls(
  controls: Cad3dOrbitControlsLike,
  mode: Cad3dNavMode = 'rotate'
): void {
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  controls.enableZoom = true;
  controls.enablePan = true;
  controls.enableRotate = true;
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI;
  applyCad3dNavMode(controls, mode);
}

export function applyCadCursorAnchoredZoom(params: {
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
  const { camera, target, minDistance, maxDistance, distanceScale, anchorX, anchorY, viewportW, viewportH } = params;

  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const oCam = camera as THREE.OrthographicCamera;
    const prevZoom = Math.max(oCam.zoom, 1e-4);
    const nextZoom = Math.min(60, Math.max(0.02, prevZoom / Math.max(distanceScale, 1e-4)));
    if (Math.abs(nextZoom - prevZoom) < 1e-6) return false;

    if (typeof anchorX === 'number' && typeof anchorY === 'number' && viewportW && viewportH && viewportW > 0 && viewportH > 0) {
      const ndcX = (anchorX / viewportW) * 2 - 1;
      const ndcY = -(anchorY / viewportH) * 2 + 1;
      const before = new THREE.Vector3(ndcX, ndcY, 0).unproject(oCam);
      oCam.zoom = nextZoom;
      oCam.updateProjectionMatrix();
      const after = new THREE.Vector3(ndcX, ndcY, 0).unproject(oCam);
      const delta = before.sub(after);
      oCam.position.add(delta);
      target.add(delta);
    } else {
      oCam.zoom = nextZoom;
      oCam.updateProjectionMatrix();
    }
    return true;
  }

  _offset.copy(camera.position).sub(target);
  const curDist = _offset.length();
  if (curDist <= 1e-6) return false;
  const minD = Math.max(minDistance, 1e-5);
  const maxD = Math.max(maxDistance, minD * 2);
  // Keep a healthy close-range pivot threshold (~8-10mm on a typical PCB) so zooming in
  // seamlessly transitions into free-way fly-through dolly instead of exponentially stalling
  // against the orbit target plane.
  const flyThreshold = Math.min(maxD * 0.06, Math.max(minD * 55, 0.0085));
  const hasCursor =
    typeof anchorX === 'number' &&
    typeof anchorY === 'number' &&
    Boolean(viewportW && viewportH && viewportW > 0 && viewportH > 0);

  if (hasCursor) {
    const ndcX = (anchorX! / viewportW!) * 2 - 1;
    const ndcY = -(anchorY! / viewportH!) * 2 + 1;
    _rayPoint.set(ndcX, ndcY, 0.5).unproject(camera);
    _rayDir.copy(_rayPoint).sub(camera.position).normalize();
  } else {
    _rayDir.copy(target).sub(camera.position).normalize();
  }

  if (distanceScale < 1 && curDist * distanceScale <= flyThreshold) {
    // Free-way fly-through dolly: glide both camera and target cleanly along the cursor ray
    // right up to pads and straight through the board without slowing down or hitting a wall.
    const stepFrac = Math.min(0.75, Math.max(0.05, 1 - distanceScale));
    const flyStep = Math.max(curDist, flyThreshold) * stepFrac * 1.45;
    _targetShift.copy(_rayDir).multiplyScalar(flyStep);
    camera.position.add(_targetShift);
    target.add(_targetShift);
    // If prior navigation collapsed curDist below flyThreshold, smoothly restore healthy pivot distance ahead
    if (curDist < flyThreshold) {
      _forward.copy(target).sub(camera.position).normalize();
      target.copy(camera.position).addScaledVector(_forward, flyThreshold);
    }
    return true;
  }

  // When zooming out from close range, guarantee a snappy linear floor so backing out never crawls
  const rawNextDist =
    distanceScale > 1 && curDist < flyThreshold * 1.5
      ? Math.max(curDist * distanceScale, curDist + flyThreshold * (distanceScale - 1) * 0.85)
      : curDist * distanceScale;
  const nextDist = Math.min(maxD, Math.max(minD, rawNextDist));
  const appliedScale = nextDist / curDist;
  if (Math.abs(appliedScale - 1) < 1e-6) return false;

  if (hasCursor) {
    _forward.copy(target).sub(camera.position).normalize();
    const denom = _rayDir.dot(_forward);
    if (denom > 0.08) {
      const hitDist = curDist / denom;
      _cursorWorld.copy(camera.position).addScaledVector(_rayDir, hitDist);
      _targetShift.copy(_cursorWorld).sub(target).multiplyScalar(1 - appliedScale);
      target.add(_targetShift);
    }
  }

  _offset.setLength(nextDist);
  camera.position.copy(target).add(_offset);
  return true;
}

export function getVisibleWorldHeightAtTarget(camera: THREE.Camera, target: THREE.Vector3): number {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const oCam = camera as THREE.OrthographicCamera;
    return Math.abs(oCam.top - oCam.bottom) / Math.max(oCam.zoom, 1e-4);
  }
  const pCam = camera as THREE.PerspectiveCamera;
  const dist = Math.max(pCam.position.distanceTo(target), 1e-4);
  const fovRad = ((pCam.fov || 45) * Math.PI) / 180;
  return 2 * dist * Math.tan(fovRad * 0.5);
}

export function panCadCameraByScreenDelta(
  camera: THREE.Camera,
  target: THREE.Vector3,
  dxCssPx: number,
  dyCssPx: number,
  viewportH: number
): void {
  if (viewportH <= 0) return;
  const worldPerPx = getVisibleWorldHeightAtTarget(camera, target) / Math.max(viewportH, 1);
  camera.updateMatrixWorld();
  _right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  _worldDelta.copy(_right).multiplyScalar(-dxCssPx * worldPerPx).addScaledVector(_up, dyCssPx * worldPerPx);
  camera.position.add(_worldDelta);
  target.add(_worldDelta);
}

export function orbitCadCameraByScreenDelta(
  camera: THREE.Camera,
  target: THREE.Vector3,
  dxPx: number,
  dyPx: number,
  viewportHeight: number
): void {
  const speed = (2 * Math.PI) / Math.max(viewportHeight * 0.55, 160);
  const offset = _offset.copy(camera.position).sub(target);
  const spherical = new THREE.Spherical().setFromVector3(offset);
  spherical.theta -= dxPx * speed;
  spherical.phi = Math.max(0.002, Math.min(Math.PI - 0.002, spherical.phi - dyPx * speed));
  offset.setFromSpherical(spherical);
  camera.position.copy(target).add(offset);
  camera.lookAt(target);
}

export function translateCadCameraDepthAndVertical(
  camera: THREE.Camera,
  target: THREE.Vector3,
  strafeXDelta: number,
  forwardZDelta: number,
  worldYDelta: number,
  viewportH: number
): void {
  const worldPerPx = getVisibleWorldHeightAtTarget(camera, target) / Math.max(viewportH, 1);
  camera.updateMatrixWorld();
  _right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _forward.copy(target).sub(camera.position).normalize();
  _worldDelta
    .set(0, 0, 0)
    .addScaledVector(_right, strafeXDelta * worldPerPx)
    .addScaledVector(_forward, forwardZDelta * worldPerPx)
    .addScaledVector(_worldUp, worldYDelta * worldPerPx);
  camera.position.add(_worldDelta);
  target.add(_worldDelta);
}

export function handleCad3dKeyDown(params: {
  event: KeyboardEvent;
  camera: THREE.Camera;
  controls: Cad3dOrbitControlsLike;
  viewportH: number;
}): boolean {
  const { event: e, camera, controls, viewportH } = params;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) {
    return false;
  }

  const key = e.key.toLowerCase();
  const stepPx = e.ctrlKey || e.metaKey ? 12 : 42;
  const vh = Math.max(viewportH, 240);

  if (e.shiftKey && (key === 'arrowleft' || key === 'arrowright' || key === 'arrowup' || key === 'arrowdown')) {
    const dx = key === 'arrowleft' ? -stepPx : key === 'arrowright' ? stepPx : 0;
    const dy = key === 'arrowup' ? -stepPx : key === 'arrowdown' ? stepPx : 0;
    orbitCadCameraByScreenDelta(camera, controls.target, dx, dy, vh);
    controls.update();
    return true;
  }

  if (key === 'arrowup' || key === 'w') {
    translateCadCameraDepthAndVertical(camera, controls.target, 0, stepPx, 0, vh);
    controls.update();
    return true;
  }
  if (key === 'arrowdown' || key === 's') {
    translateCadCameraDepthAndVertical(camera, controls.target, 0, -stepPx, 0, vh);
    controls.update();
    return true;
  }
  if (key === 'arrowleft' || key === 'a') {
    translateCadCameraDepthAndVertical(camera, controls.target, -stepPx, 0, 0, vh);
    controls.update();
    return true;
  }
  if (key === 'arrowright' || key === 'd') {
    translateCadCameraDepthAndVertical(camera, controls.target, stepPx, 0, 0, vh);
    controls.update();
    return true;
  }
  if (key === 'e' || key === 'pageup') {
    translateCadCameraDepthAndVertical(camera, controls.target, 0, 0, stepPx, vh);
    controls.update();
    return true;
  }
  if (key === 'q' || key === 'pagedown') {
    translateCadCameraDepthAndVertical(camera, controls.target, 0, 0, -stepPx, vh);
    controls.update();
    return true;
  }
  if (key === '+' || key === '=' || key === '-' || key === '_') {
    const scale = key === '+' || key === '=' ? 0.82 : 1.22;
    const changed = applyCadCursorAnchoredZoom({
      camera,
      target: controls.target,
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
      distanceScale: scale,
    });
    if (changed) controls.update();
    return changed;
  }

  return false;
}

export interface Cad3dDampingStepResult {
  /** True when the camera moved/rotated beyond sub-pixel scale-aware precision (safe for meter-scale PCBs). */
  moved: boolean;
  /** True when the demand-driven rAF loop should stay alive (active drag OR damping settle tail). */
  keepAlive: boolean;
}

/**
 * High-precision, scale-aware damping tracker for Three.js OrbitControls.
 *
 * Three.js OrbitControls.update() compares `lastPosition.distanceToSquared(position) > 1e-6`,
 * which is 1.0mm in meter-scale KiCad PCB GLBs. Rotation is unaffected (quaternion dot is
 * scale-invariant), so Rotate stays 60fps smooth while Pan/Move when zoomed in drops below
 * 1mm/frame, returning `false` and killing demand-driven rAF loops mid-drag.
 */
export function createCad3dDampingTracker(): {
  step: (
    camera: THREE.Camera,
    controls: Cad3dOrbitControlsLike,
    isInteracting: boolean
  ) => Cad3dDampingStepResult;
} {
  const prevPos = new THREE.Vector3();
  const prevTarget = new THREE.Vector3();
  const prevQuat = new THREE.Quaternion();

  return {
    step(camera, controls, isInteracting) {
      prevPos.copy(camera.position);
      prevTarget.copy(controls.target);
      prevQuat.copy(camera.quaternion);

      const nativeMoved = Boolean(controls.update());

      const dist = Math.max(camera.position.distanceTo(controls.target), 1e-4);
      const posEps = Math.max(dist * 2.5e-4, 1.5e-6);
      const posEpsSq = posEps * posEps;

      const posDeltaSq = prevPos.distanceToSquared(camera.position);
      const targetDeltaSq = prevTarget.distanceToSquared(controls.target);
      const quatDot = Math.min(1, Math.abs(prevQuat.dot(camera.quaternion)));
      const quatDelta = 8 * (1 - quatDot);

      const moved =
        posDeltaSq > posEpsSq ||
        targetDeltaSq > posEpsSq ||
        quatDelta > 2e-6 ||
        (nativeMoved && (posDeltaSq > posEpsSq * 0.25 || targetDeltaSq > posEpsSq * 0.25 || quatDelta > 5e-7));

      return {
        moved,
        keepAlive: isInteracting || moved,
      };
    },
  };
}
