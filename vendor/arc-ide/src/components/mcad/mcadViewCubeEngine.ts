import * as THREE from 'three';
import { isSoftwareGl } from './mcadCadLoader';
import { installWebgl3dTexturePixelStoreGuard } from './mcadStencilSectionCap';
import type { CameraPreset } from './Mcad3DViewer';

export interface ViewCubeZoneHit {
  id: string;
  label: string;
  direction: [number, number, number];
  preset?: CameraPreset;
}

export interface ViewCubeEngineHandle {
  syncCamera: (mainCamera: THREE.Camera) => void;
  updateHover: (ndcX: number | null, ndcY: number | null) => ViewCubeZoneHit | null;
  pickAt: (ndcX: number, ndcY: number) => ViewCubeZoneHit | null;
  dispose: () => void;
}

const FACE_HALF = 0.5;
const INNER_HALF = 0.33;
const STRIP_THICK = FACE_HALF - INNER_HALF; // 0.17
const STRIP_CENTER = INNER_HALF + STRIP_THICK * 0.5; // 0.415
const CAM_DIST = 4.2;

function createFaceLabelTexture(text: string, maxAniso: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.font = '700 62px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(text, size / 2, size / 2 + 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAniso, 8);
  tex.needsUpdate = true;
  return tex;
}

function createAxisBadgeTexture(letter: string, colorHex: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#0F131A';
    ctx.fill();
    ctx.font = '800 32px Inter, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = colorHex;
    ctx.fillText(letter, size / 2, size / 2 + 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function zoneMeta(ix: number, iy: number, iz: number): ViewCubeZoneHit {
  const parts: string[] = [];
  if (iy === 1) parts.push('TOP');
  else if (iy === -1) parts.push('BOT');
  if (iz === 1) parts.push('FRONT');
  else if (iz === -1) parts.push('BACK');
  if (ix === -1) parts.push('LEFT');
  else if (ix === 1) parts.push('RIGHT');

  const id = `${ix}_${iy}_${iz}`;
  const label = parts.join(' · ');

  let preset: CameraPreset | undefined;
  if (parts.length === 1) {
    if (iy === 1) preset = 'top';
    else if (iy === -1) preset = 'bottom';
    else if (iz === 1) preset = 'front';
    else if (iz === -1) preset = 'back';
    else if (ix === -1) preset = 'left';
    else if (ix === 1) preset = 'right';
  } else if (ix === 1 && iy === 1 && iz === 1) {
    preset = 'iso';
  }

  return { id, label, direction: [ix, iy, iz], preset };
}

export function createViewCubeEngine(canvas: HTMLCanvasElement, sizePx: number): ViewCubeEngineHandle | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }

  installWebgl3dTexturePixelStoreGuard(renderer);
  const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(sizePx, sizePx, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const cubeCamera = new THREE.PerspectiveCamera(34, 1, 0.5, 20);
  // Match initial Mcad3DViewer ISO orientation cleanly
  cubeCamera.position.set(0.65, 0.72, 0.65).normalize().multiplyScalar(CAM_DIST);
  cubeCamera.lookAt(0, 0, 0);
  cubeCamera.updateMatrixWorld(true);

  scene.add(new THREE.AmbientLight(0xffffff, 0.95));
  const key = new THREE.DirectionalLight(0xf8fafc, 1.15);
  key.position.set(2.5, 4, 3);
  const rim = new THREE.DirectionalLight(0x93c5fd, 0.6);
  rim.position.set(-3, -2, -2);
  scene.add(key, rim);

  const cubeGroup = new THREE.Group();
  scene.add(cubeGroup);

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];
  const pickMeshes: THREE.Mesh[] = [];

  const FACE_COLOR = 0x1e2430;
  const EDGE_COLOR = 0x262f40;
  const CORNER_COLOR = 0x2e394d;
  const HOVER_COLOR = 0x2563eb;

  for (let ix = -1; ix <= 1; ix++) {
    for (let iy = -1; iy <= 1; iy++) {
      for (let iz = -1; iz <= 1; iz++) {
        if (ix === 0 && iy === 0 && iz === 0) continue;

        const w = ix === 0 ? INNER_HALF * 2 : STRIP_THICK;
        const h = iy === 0 ? INNER_HALF * 2 : STRIP_THICK;
        const d = iz === 0 ? INNER_HALF * 2 : STRIP_THICK;

        const px = ix * STRIP_CENTER;
        const py = iy * STRIP_CENTER;
        const pz = iz * STRIP_CENTER;

        const meta = zoneMeta(ix, iy, iz);
        const nonZeroCount = Math.abs(ix) + Math.abs(iy) + Math.abs(iz);
        const baseHex = nonZeroCount === 1 ? FACE_COLOR : nonZeroCount === 2 ? EDGE_COLOR : CORNER_COLOR;

        const geo = new THREE.BoxGeometry(w, h, d);
        const mat = new THREE.MeshStandardMaterial({
          color: baseHex,
          roughness: 0.55,
          metalness: 0.12,
        });
        disposableGeos.push(geo);
        disposableMats.push(mat);

        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(px, py, pz);
        mesh.userData.zone = meta;
        mesh.userData.baseHex = baseHex;
        cubeGroup.add(mesh);
        pickMeshes.push(mesh);
      }
    }
  }

  // Outer crisp cube border edges
  const outerBox = new THREE.BoxGeometry(1.002, 1.002, 1.002);
  const wireGeo = new THREE.EdgesGeometry(outerBox);
  outerBox.dispose();
  const wireMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.65 });
  disposableGeos.push(wireGeo);
  disposableMats.push(wireMat);
  const wireframe = new THREE.LineSegments(wireGeo, wireMat);
  wireframe.raycast = () => {};
  cubeGroup.add(wireframe);

  // Subtle inner panel seams so face vs bevel zones read crisply
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const facePlacements: Array<{
    label: string;
    pos: [number, number, number];
    rot: [number, number, number];
  }> = [
    { label: 'FRONT', pos: [0, 0, 0.502], rot: [0, 0, 0] },
    { label: 'BACK', pos: [0, 0, -0.502], rot: [0, Math.PI, 0] },
    { label: 'RIGHT', pos: [0.502, 0, 0], rot: [0, Math.PI / 2, 0] },
    { label: 'LEFT', pos: [-0.502, 0, 0], rot: [0, -Math.PI / 2, 0] },
    { label: 'TOP', pos: [0, 0.502, 0], rot: [-Math.PI / 2, 0, 0] },
    { label: 'BOT', pos: [0, -0.502, 0], rot: [Math.PI / 2, 0, 0] },
  ];

  const decalGeo = new THREE.PlaneGeometry(INNER_HALF * 2, INNER_HALF * 2);
  disposableGeos.push(decalGeo);

  for (const fp of facePlacements) {
    const tex = createFaceLabelTexture(fp.label, maxAniso);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    disposableTexs.push(tex);
    disposableMats.push(mat);

    const decal = new THREE.Mesh(decalGeo, mat);
    decal.position.set(...fp.pos);
    decal.rotation.set(...fp.rot);
    decal.raycast = () => {};
    cubeGroup.add(decal);
  }

  // Minimalist RGB X/Y/Z axis triad anchored at the (-X, -Y, -Z) corner extending cleanly past cube silhouette
  const triadOrigin = new THREE.Vector3(-0.56, -0.56, -0.56);
  const axisDefs: Array<{ dir: THREE.Vector3; color: number; letter: string; badgeHex: string }> = [
    { dir: new THREE.Vector3(1, 0, 0), color: 0xf43f5e, letter: 'X', badgeHex: '#FB7185' },
    { dir: new THREE.Vector3(0, 1, 0), color: 0x10b981, letter: 'Y', badgeHex: '#34D399' },
    { dir: new THREE.Vector3(0, 0, 1), color: 0x3b82f6, letter: 'Z', badgeHex: '#60A5FA' },
  ];
  for (const ax of axisDefs) {
    const end = triadOrigin.clone().addScaledVector(ax.dir, 1.24);
    const lineGeo = new THREE.BufferGeometry().setFromPoints([triadOrigin, end]);
    const lineMat = new THREE.LineBasicMaterial({ color: ax.color });
    disposableGeos.push(lineGeo);
    disposableMats.push(lineMat);
    const line = new THREE.Line(lineGeo, lineMat);
    line.raycast = () => {};
    cubeGroup.add(line);

    const spriteTex = createAxisBadgeTexture(ax.letter, ax.badgeHex);
    const spriteMat = new THREE.SpriteMaterial({ map: spriteTex, transparent: true, depthTest: false });
    disposableTexs.push(spriteTex);
    disposableMats.push(spriteMat);
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(triadOrigin).addScaledVector(ax.dir, 1.38);
    sprite.scale.set(0.24, 0.24, 1);
    sprite.raycast = () => {};
    cubeGroup.add(sprite);
  }

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const lastQuat = new THREE.Quaternion();
  let hoveredMesh: THREE.Mesh | null = null;
  let disposed = false;

  const renderNow = () => {
    if (disposed) return;
    renderer.render(scene, cubeCamera);
  };

  renderNow();

  const pickMeshAt = (ndcX: number, ndcY: number): THREE.Mesh | null => {
    pointerNdc.set(ndcX, ndcY);
    raycaster.setFromCamera(pointerNdc, cubeCamera);
    const hits = raycaster.intersectObjects(pickMeshes, false);
    return hits.length > 0 ? (hits[0]!.object as THREE.Mesh) : null;
  };

  return {
    syncCamera: (mainCamera: THREE.Camera) => {
      if (disposed) return;
      if (lastQuat.angleTo(mainCamera.quaternion) < 1e-4) return;
      lastQuat.copy(mainCamera.quaternion);
      cubeCamera.quaternion.copy(mainCamera.quaternion);
      cubeCamera.position.set(0, 0, CAM_DIST).applyQuaternion(mainCamera.quaternion);
      cubeCamera.updateMatrixWorld(true);
      renderNow();
    },
    updateHover: (ndcX: number | null, ndcY: number | null): ViewCubeZoneHit | null => {
      if (disposed) return null;
      const nextMesh = ndcX !== null && ndcY !== null ? pickMeshAt(ndcX, ndcY) : null;
      if (nextMesh !== hoveredMesh) {
        if (hoveredMesh) {
          (hoveredMesh.material as THREE.MeshStandardMaterial).color.setHex(hoveredMesh.userData.baseHex);
        }
        hoveredMesh = nextMesh;
        if (hoveredMesh) {
          (hoveredMesh.material as THREE.MeshStandardMaterial).color.setHex(HOVER_COLOR);
        }
        renderNow();
      }
      return hoveredMesh ? (hoveredMesh.userData.zone as ViewCubeZoneHit) : null;
    },
    pickAt: (ndcX: number, ndcY: number): ViewCubeZoneHit | null => {
      if (disposed) return null;
      const mesh = pickMeshAt(ndcX, ndcY);
      return mesh ? (mesh.userData.zone as ViewCubeZoneHit) : null;
    },
    dispose: () => {
      disposed = true;
      disposableGeos.forEach((g) => g.dispose());
      disposableMats.forEach((m) => m.dispose());
      disposableTexs.forEach((t) => t.dispose());
      renderer.dispose();
    },
  };
}
