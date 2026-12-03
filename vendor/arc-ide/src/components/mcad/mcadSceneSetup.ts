import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { disposeObject3D, McadModelStats } from './mcadMeshBatcher';
import { findSnapVertexOrPoint, SnapFeatureType } from './mcadCadLoader';
import { installWebgl3dTexturePixelStoreGuard } from './mcadStencilSectionCap';

export interface McadSceneRig {
  scene: THREE.Scene;
  grid: THREE.GridHelper;
  sectionGuide: THREE.Mesh;
  explodeGuideGroup: THREE.Group;
  measureGroup: THREE.Group;
  snapDot: THREE.Mesh;
  envTarget: THREE.WebGLRenderTarget;
}

const _tmpBox = new THREE.Box3();
const _tmpMid = new THREE.Vector3();
const _partCenterA = new THREE.Vector3();
const _partCenterB = new THREE.Vector3();

export function buildMcadStudioScene(renderer: THREE.WebGLRenderer): McadSceneRig {
  installWebgl3dTexturePixelStoreGuard(renderer);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x12151d);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const roomEnv = new RoomEnvironment();
  const envTarget = pmrem.fromScene(roomEnv);
  scene.environment = envTarget.texture;
  roomEnv.dispose();
  pmrem.dispose();

  scene.add(new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.85));
  const keyLight = new THREE.DirectionalLight(0xfffbeb, 1.45);
  keyLight.position.set(100, 140, 110);
  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.72);
  fillLight.position.set(-90, 45, -70);
  const rimLight = new THREE.DirectionalLight(0xe0f2fe, 0.65);
  rimLight.position.set(0, 95, -130);
  scene.add(keyLight, fillLight, rimLight);

  // Soft procedural radial contact shadow plane beneath the model (zero external assets)
  if (typeof document !== 'undefined') {
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 256;
    shCanvas.height = 256;
    const sctx = shCanvas.getContext('2d');
    if (sctx) {
      const grad = sctx.createRadialGradient(128, 128, 12, 128, 128, 124);
      grad.addColorStop(0, 'rgba(2, 6, 23, 0.52)');
      grad.addColorStop(0.55, 'rgba(2, 6, 23, 0.22)');
      grad.addColorStop(1, 'rgba(2, 6, 23, 0.0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 256, 256);
      const shTex = new THREE.CanvasTexture(shCanvas);
      shTex.flipY = false;
      const shadowPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(170, 170),
        new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false, opacity: 0.75 })
      );
      shadowPlane.name = '__contact_shadow__';
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.position.y = -17.92;
      shadowPlane.raycast = () => {};
      scene.add(shadowPlane);
    }
  }

  const grid = new THREE.GridHelper(300, 30, 0x475569, 0x242d3d);
  grid.position.y = -18;
  grid.raycast = () => {};
  scene.add(grid);

  const sectionGuide = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  sectionGuide.visible = false;
  sectionGuide.raycast = () => {};
  scene.add(sectionGuide);

  const explodeGuideGroup = new THREE.Group();
  explodeGuideGroup.name = '__explode_guides__';
  explodeGuideGroup.visible = false;
  scene.add(explodeGuideGroup);

  const measureGroup = new THREE.Group();
  measureGroup.name = '__measure_overlay__';
  scene.add(measureGroup);

  const snapDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.9, 16, 16),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      depthWrite: false,
    })
  );
  snapDot.renderOrder = 1000;
  snapDot.frustumCulled = false;
  snapDot.visible = false;
  snapDot.raycast = () => {};
  scene.add(snapDot);

  return { scene, grid, sectionGuide, explodeGuideGroup, measureGroup, snapDot, envTarget };
}

export function clearMeasureOverlayGroup(measureGroup: THREE.Group | null): void {
  if (!measureGroup) return;
  while (measureGroup.children.length > 0) {
    const child = measureGroup.children[0]!;
    measureGroup.remove(child);
    disposeObject3D(child);
  }
}

function drawDistanceLabelCanvas(canvas: HTMLCanvasElement, text: string, locked: boolean): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const padX = 14, w = canvas.width - 28, h = 48, y = 12, r = 12;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(padX, y, w, h, r);
  else ctx.rect(padX, y, w, h);
  ctx.fillStyle = locked ? '#0F172A' : '#161B24';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = locked ? '#10B981' : '#38BDF8';
  ctx.stroke();
  ctx.font = '700 28px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
}

function updateMeasureSprite(
  measureGroup: THREE.Group, pointA: THREE.Vector3, pointB: THREE.Vector3,
  stats: McadModelStats, locked: boolean, camera?: THREE.Camera
): void {
  let sprite = measureGroup.getObjectByName('__measure_label__') as THREE.Sprite | undefined;
  const dist = pointA.distanceTo(pointB);
  if (dist < 0.001) { if (sprite) sprite.visible = false; return; }
  const label = `${dist.toFixed(2)} mm`;
  const stateKey = `${label}:${locked ? '1' : '0'}`;

  if (!sprite) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 72;
    drawDistanceLabelCanvas(canvas, label, locked);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
    sprite.name = '__measure_label__';
    sprite.renderOrder = 1002;
    sprite.frustumCulled = false;
    sprite.raycast = () => {};
    sprite.userData = { canvas, tex, stateKey };
    measureGroup.add(sprite);
  } else {
    sprite.visible = true;
    if (sprite.userData?.stateKey !== stateKey && sprite.userData?.canvas && sprite.userData?.tex) {
      drawDistanceLabelCanvas(sprite.userData.canvas as HTMLCanvasElement, label, locked);
      (sprite.userData.tex as THREE.CanvasTexture).needsUpdate = true;
      sprite.userData.stateKey = stateKey;
    }
  }

  _tmpMid.addVectors(pointA, pointB).multiplyScalar(0.5);
  sprite.position.copy(_tmpMid);
  const baseScale = camera ? Math.max(camera.position.distanceTo(_tmpMid) * 0.15, 2.5) : Math.max(stats.assemblySize.length() * 0.16, 12);
  sprite.scale.set(baseScale, baseScale * (72 / 256), 1);
}

export function setMeasureStartPoint(
  measureGroup: THREE.Group,
  stats: McadModelStats,
  pointA: THREE.Vector3
): void {
  clearMeasureOverlayGroup(measureGroup);

  const dotRadius = Math.max(stats.assemblySize.length() * 0.0085, 0.6);
  const markerA = new THREE.Mesh(
    new THREE.SphereGeometry(dotRadius, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, depthWrite: false })
  );
  markerA.name = '__measure_point_a__';
  markerA.position.copy(pointA);
  markerA.renderOrder = 1000;
  markerA.frustumCulled = false;
  markerA.raycast = () => {};
  measureGroup.add(markerA);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([pointA, pointA.clone()]);
  lineGeo.computeBoundingSphere();
  const rubberband = new THREE.Line(
    lineGeo,
    new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.9,
    })
  );
  rubberband.name = '__measure_rubberband__';
  rubberband.renderOrder = 998;
  rubberband.frustumCulled = false;
  rubberband.raycast = () => {};
  measureGroup.add(rubberband);
}

export function updateMeasureRubberband(
  measureGroup: THREE.Group,
  stats: McadModelStats,
  pointA: THREE.Vector3,
  hoverPoint: THREE.Vector3,
  camera?: THREE.Camera
): void {
  let rubberband = measureGroup.getObjectByName('__measure_rubberband__') as THREE.Line | undefined;
  if (!rubberband) {
    const lineGeo = new THREE.BufferGeometry().setFromPoints([pointA, hoverPoint]);
    lineGeo.computeBoundingSphere();
    rubberband = new THREE.Line(
      lineGeo,
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.9,
      })
    );
    rubberband.name = '__measure_rubberband__';
    rubberband.renderOrder = 998;
    rubberband.frustumCulled = false;
    rubberband.raycast = () => {};
    measureGroup.add(rubberband);
  } else {
    rubberband.geometry.setFromPoints([pointA, hoverPoint]);
    rubberband.geometry.computeBoundingSphere();
    rubberband.frustumCulled = false;
    rubberband.visible = true;
  }

  updateMeasureSprite(measureGroup, pointA, hoverPoint, stats, false, camera);
}

export function finalizeMeasure(
  measureGroup: THREE.Group,
  stats: McadModelStats,
  pointA: THREE.Vector3,
  pointB: THREE.Vector3,
  camera?: THREE.Camera
): { distanceMm: number; dx: number; dy: number; dz: number } {
  const rubberband = measureGroup.getObjectByName('__measure_rubberband__');
  if (rubberband) {
    measureGroup.remove(rubberband);
    disposeObject3D(rubberband);
  }

  const dotRadius = Math.max(stats.assemblySize.length() * 0.0085, 0.6);
  const markerB = new THREE.Mesh(
    new THREE.SphereGeometry(dotRadius, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0x10b981, depthTest: false, depthWrite: false })
  );
  markerB.name = '__measure_point_b__';
  markerB.position.copy(pointB);
  markerB.renderOrder = 1000;
  markerB.frustumCulled = false;
  markerB.raycast = () => {};
  measureGroup.add(markerB);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([pointA, pointB]);
  lineGeo.computeBoundingSphere();
  const finalLine = new THREE.Line(
    lineGeo,
    new THREE.LineBasicMaterial({
      color: 0x10b981,
      depthTest: false,
      depthWrite: false,
    })
  );
  finalLine.name = '__measure_locked_line__';
  finalLine.renderOrder = 998;
  finalLine.frustumCulled = false;
  finalLine.raycast = () => {};
  measureGroup.add(finalLine);

  updateMeasureSprite(measureGroup, pointA, pointB, stats, true, camera);

  return {
    distanceMm: Math.round(pointA.distanceTo(pointB) * 100) / 100,
    dx: Math.round((pointB.x - pointA.x) * 100) / 100,
    dy: Math.round((pointB.y - pointA.y) * 100) / 100,
    dz: Math.round((pointB.z - pointA.z) * 100) / 100,
  };
}

const _tmpHitPt = new THREE.Vector3();

/**
 * High-speed Box3-culled, front-to-back early-exit & clipping-plane-aware raycast picking.
 */
export function pickVisibleCadPart(
  e: PointerEvent,
  dom: HTMLCanvasElement,
  camera: THREE.Camera,
  raycaster: THREE.Raycaster,
  mouse: THREE.Vector2,
  stats: McadModelStats | null,
  clippingPlanes?: THREE.Plane[],
  snapFeatures: boolean = true
): {
  hit: THREE.Intersection;
  stats: McadModelStats;
  snappedPoint: THREE.Vector3;
  snapType: SnapFeatureType;
} | null {
  if (!stats) return null;
  const rect = dom.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);

  const candidates: Array<{ mesh: THREE.Object3D; boxDistSq: number }> = [];
  for (let i = 0; i < stats.partList.length; i++) {
    const p = stats.partList[i]!;
    if (!p.visible || !p.mesh.visible) continue;
    const geoBox = p.localBox || p.mesh.geometry?.boundingBox;
    if (geoBox) {
      _tmpBox.copy(geoBox).applyMatrix4(p.mesh.matrixWorld);
      const boxHit = raycaster.ray.intersectBox(_tmpBox, _tmpHitPt);
      if (boxHit) {
        candidates.push({
          mesh: p.mesh,
          boxDistSq: raycaster.ray.origin.distanceToSquared(boxHit),
        });
      }
    } else {
      candidates.push({ mesh: p.mesh, boxDistSq: 0 });
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length > 1) {
    candidates.sort((a, b) => a.boxDistSq - b.boxDistSq);
  }

  let validHit: THREE.Intersection | undefined;
  let bestDist = Infinity;
  let bestDistSq = Infinity;
  const planes = clippingPlanes || [];

  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c]!;
    if (validHit && cand.boxDistSq >= bestDistSq) {
      break;
    }
    const hits = raycaster.intersectObject(cand.mesh, false);
    for (let i = 0; i < hits.length; i++) {
      const candidateHit = hits[i]!;
      if (candidateHit.distance >= bestDist) break;
      let clipped = false;
      for (let j = 0; j < planes.length; j++) {
        if (planes[j]!.distanceToPoint(candidateHit.point) < -1e-4) {
          clipped = true;
          break;
        }
      }
      if (!clipped) {
        validHit = candidateHit;
        bestDist = candidateHit.distance;
        bestDistSq = bestDist * bestDist;
        break;
      }
    }
  }

  if (!validHit) return null;
  if (!snapFeatures) {
    return {
      hit: validHit,
      stats,
      snappedPoint: validHit.point,
      snapType: 'surface',
    };
  }
  const snapped = findSnapVertexOrPoint(validHit, stats, camera, rect.height);
  return {
    hit: validHit,
    stats,
    snappedPoint: snapped.point,
    snapType: snapped.snapType,
  };
}

export function updateExplodeGuideLines(
  guideGroup: THREE.Group | null,
  stats: McadModelStats | null,
  explodeFactor: number,
  enabled: boolean
): void {
  if (!guideGroup) return;
  if (!enabled || !stats || explodeFactor <= 0.015) {
    guideGroup.visible = false;
    return;
  }

  const linePositions: number[] = [];
  const limit = Math.min(stats.partList.length, 250);
  for (let i = 0; i < limit; i++) {
    const part = stats.partList[i]!;
    if (!part.mesh.visible || part.explodeVector.lengthSq() < 1e-4) continue;
    const deltaX = part.mesh.position.x - part.basePosition.x;
    const deltaY = part.mesh.position.y - part.basePosition.y;
    const deltaZ = part.mesh.position.z - part.basePosition.z;
    if (deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ < 0.5) continue;

    _partCenterA.copy(part.center);
    _partCenterB.set(part.center.x + deltaX, part.center.y + deltaY, part.center.z + deltaZ);
    linePositions.push(
      _partCenterA.x, _partCenterA.y, _partCenterA.z,
      _partCenterB.x, _partCenterB.y, _partCenterB.z
    );
  }

  if (linePositions.length === 0) {
    guideGroup.visible = false;
    return;
  }

  let lines = guideGroup.getObjectByName('__explode_lines__') as THREE.LineSegments | undefined;
  if (!lines) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
    geo.computeBoundingSphere();
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42, depthWrite: false });
    lines = new THREE.LineSegments(geo, mat);
    lines.name = '__explode_lines__';
    lines.frustumCulled = false;
    lines.raycast = () => {};
    guideGroup.add(lines);
  } else {
    const existingAttr = lines.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (existingAttr && existingAttr.array.length === linePositions.length) {
      (existingAttr.array as Float32Array).set(linePositions);
      existingAttr.needsUpdate = true;
    } else {
      lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
    }
    lines.geometry.computeBoundingSphere();
  }
  guideGroup.visible = true;
}

export function syncViewCubeCssMatrix(cubeEl: HTMLDivElement | null | undefined, camera: THREE.Camera): void {
  if (!cubeEl) return;
  camera.updateMatrixWorld();
  const e = camera.matrixWorldInverse.elements;
  const m = [
    e[0], -e[1], e[2], 0,
    -e[4], e[5], -e[6], 0,
    e[8], -e[9], e[10], 0,
    0, 0, 0, 1,
  ].map((n) => Number((n ?? 0).toFixed(6)));
  cubeEl.style.transform = `matrix3d(${m.join(',')})`;
}

const _sharedSectionPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
const _sharedSectionPlanes = [_sharedSectionPlane];

export function updateSectionPlaneGuide(
  renderer: THREE.WebGLRenderer,
  guide: THREE.Mesh | null,
  stats: McadModelStats | null,
  axis: 'none' | 'x' | 'y' | 'z',
  offset: number,
  inverted: boolean
): void {
  if (axis === 'none') {
    if (renderer.clippingPlanes.length > 0) {
      renderer.clippingPlanes = [];
    }
    if (guide) guide.visible = false;
    return;
  }

  const sign = inverted ? 1 : -1;
  _sharedSectionPlane.normal.set(axis === 'x' ? sign : 0, axis === 'y' ? sign : 0, axis === 'z' ? sign : 0);
  _sharedSectionPlane.constant = inverted ? -offset : offset;
  if (renderer.clippingPlanes !== _sharedSectionPlanes) {
    renderer.clippingPlanes = _sharedSectionPlanes;
  }

  if (guide) {
    const ctr = stats?.assemblyCenter || new THREE.Vector3();
    const span = stats ? Math.max(stats.assemblySize.x, stats.assemblySize.y, stats.assemblySize.z) * 1.35 : 150;
    guide.visible = true;
    guide.scale.set(span, span, 1);
    guide.rotation.set(0, 0, 0);
    if (axis === 'x') {
      guide.rotation.y = Math.PI / 2;
      guide.position.set(offset, ctr.y, ctr.z);
    } else if (axis === 'y') {
      guide.rotation.x = Math.PI / 2;
      guide.position.set(ctr.x, offset, ctr.z);
    } else {
      guide.position.set(ctr.x, ctr.y, offset);
    }
  }
}
