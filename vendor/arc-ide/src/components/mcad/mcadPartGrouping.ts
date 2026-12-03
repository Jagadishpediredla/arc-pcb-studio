import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const WRAPPER_NODE_NAMES = new Set([
  '', 'SCENE', 'ROOTNODE', 'ROOT', 'WORLD', 'DEFAULT', 'MODEL',
  'ASSEMBLY', 'AUXSCENE', 'GLTF_SCENE', 'STARTER_ENCLOSURE_ASSEMBLY',
]);

const GENERIC_PRIMITIVE_PREFIXES = new Set([
  'PART', 'MESH', 'NODE', 'OBJECT', 'GROUP', 'SOLID', 'SHAPE', 'FACE', 'SURF',
  'SURFACE', 'PRIMITIVE', 'PRIM', 'BODY', 'PIN', 'PAD', 'PADS', 'LEAD', 'CAP',
  'TERMINAL', 'TAB', 'CYLINDER', 'SPHERE', 'BOX', 'CUBE', 'CONE', 'TORUS', 'PLANE',
  'EXTRUDE', 'REVOLVE', 'FILLET', 'CHAMFER', 'COMPOUND', 'SHELL', 'STEP', 'POLY', 'POLYGON',
]);

const PCB_LAYER_TOKENS = new Set([
  'BOARD', 'PCB', 'SUBSTRATE', 'COPPER', 'MASK', 'SILK', 'SILKSCREEN', 'VIA', 'TRACK',
  'TRACE', 'ZONE', 'FCU', 'BCU', 'F_CU', 'B_CU', 'EDGE_CUTS', 'COURTYARD', 'FAB', 'DRILL', 'PTH', 'NPTH',
]);

const _normalMat = new THREE.Matrix3();
const _tmpColor = new THREE.Color();

export function isGenericPrimitiveName(rawName: string): boolean {
  const trimmed = rawName.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  if (WRAPPER_NODE_NAMES.has(upper)) return true;
  const firstToken = upper.split(/[^A-Z0-9]+/).filter(Boolean)[0] || '';
  if (!firstToken) return true;
  const alphaPrefix = firstToken.replace(/\d+$/, '');
  return !alphaPrefix || GENERIC_PRIMITIVE_PREFIXES.has(alphaPrefix);
}

function isPcbLayerNodeName(rawName: string): boolean {
  const upper = rawName.trim().toUpperCase();
  if (!upper) return false;
  if (PCB_LAYER_TOKENS.has(upper)) return true;
  return upper.split(/[^A-Z0-9_]+/).filter(Boolean).some((t) => PCB_LAYER_TOKENS.has(t));
}

function extractEcadRefDesignator(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^([A-Za-z]{1,4}\d+)(?:$|[_:\-\s./(])/);
  if (!match) return null;
  const candidate = match[1]!.toUpperCase();
  const prefix = candidate.replace(/\d+$/, '');
  if (GENERIC_PRIMITIVE_PREFIXES.has(prefix) || PCB_LAYER_TOKENS.has(prefix)) return null;
  return candidate;
}

function countGeoTriangles(geo: THREE.BufferGeometry): number {
  if (geo.index) return Math.floor(geo.index.count / 3);
  const pos = geo.getAttribute('position');
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Transforms geometry positions & normals into root space and bakes the source material color
 * into a 3-channel RGB `color` vertex attribute so multi-material sub-meshes of a component
 * can be merged into a single `THREE.Mesh` draw call while preserving their original colors.
 */
function transformAndBakeVertexColorGeometry(
  geo: THREE.BufferGeometry,
  relMatrix: THREE.Matrix4,
  mat: THREE.Material | undefined
): THREE.BufferGeometry {
  const srcGeo = geo.index ? geo.toNonIndexed() : geo;
  const out = new THREE.BufferGeometry();

  const srcPos = srcGeo.getAttribute('position');
  const vertCount = srcPos.count;
  const dstPosArr = new Float32Array(vertCount * 3);

  const e = relMatrix.elements;
  const m00 = e[0], m01 = e[4], m02 = e[8], m03 = e[12];
  const m10 = e[1], m11 = e[5], m12 = e[9], m13 = e[13];
  const m20 = e[2], m21 = e[6], m22 = e[10], m23 = e[14];

  for (let i = 0; i < vertCount; i++) {
    const rawX = srcPos.getX(i), rawY = srcPos.getY(i), rawZ = srcPos.getZ(i);
    const x = Number.isFinite(rawX) ? rawX : 0;
    const y = Number.isFinite(rawY) ? rawY : 0;
    const z = Number.isFinite(rawZ) ? rawZ : 0;
    const idx = i * 3;
    const tx = m00 * x + m01 * y + m02 * z + m03;
    const ty = m10 * x + m11 * y + m12 * z + m13;
    const tz = m20 * x + m21 * y + m22 * z + m23;
    dstPosArr[idx] = Number.isFinite(tx) ? tx : 0;
    dstPosArr[idx + 1] = Number.isFinite(ty) ? ty : 0;
    dstPosArr[idx + 2] = Number.isFinite(tz) ? tz : 0;
  }
  out.setAttribute('position', new THREE.BufferAttribute(dstPosArr, 3));

  const srcNorm = srcGeo.getAttribute('normal');
  if (srcNorm && srcNorm.count === vertCount) {
    _normalMat.getNormalMatrix(relMatrix);
    const ne = _normalMat.elements;
    const n00 = ne[0], n01 = ne[3], n02 = ne[6];
    const n10 = ne[1], n11 = ne[4], n12 = ne[7];
    const n20 = ne[2], n21 = ne[5], n22 = ne[8];
    const dstNormArr = new Float32Array(vertCount * 3);

    for (let i = 0; i < vertCount; i++) {
      const nx = srcNorm.getX(i), ny = srcNorm.getY(i), nz = srcNorm.getZ(i);
      let tx = n00 * nx + n01 * ny + n02 * nz;
      let ty = n10 * nx + n11 * ny + n12 * nz;
      let tz = n20 * nx + n21 * ny + n22 * nz;
      const len = Math.hypot(tx, ty, tz);
      if (len > 1e-6) { tx /= len; ty /= len; tz /= len; }
      const idx = i * 3;
      dstNormArr[idx] = tx;
      dstNormArr[idx + 1] = ty;
      dstNormArr[idx + 2] = tz;
    }
    out.setAttribute('normal', new THREE.BufferAttribute(dstNormArr, 3));
  } else {
    out.computeVertexNormals();
  }

  const anyMat = mat as any;
  if (anyMat?.color instanceof THREE.Color) _tmpColor.copy(anyMat.color);
  else _tmpColor.setHex(0x94a3b8);
  const mr = _tmpColor.r, mg = _tmpColor.g, mb = _tmpColor.b;

  const srcCol = srcGeo.getAttribute('color');
  const dstColArr = new Float32Array(vertCount * 3);
  if (srcCol && srcCol.count === vertCount) {
    for (let i = 0; i < vertCount; i++) {
      const idx = i * 3;
      dstColArr[idx] = srcCol.getX(i) * mr;
      dstColArr[idx + 1] = srcCol.getY(i) * mg;
      dstColArr[idx + 2] = srcCol.getZ(i) * mb;
    }
  } else {
    for (let i = 0; i < vertCount; i++) {
      const idx = i * 3;
      dstColArr[idx] = mr;
      dstColArr[idx + 1] = mg;
      dstColArr[idx + 2] = mb;
    }
  }
  out.setAttribute('color', new THREE.BufferAttribute(dstColArr, 3));

  if (srcGeo !== geo) srcGeo.dispose();
  return out;
}

interface RawMeshEntry {
  mesh: THREE.Mesh;
  mat: THREE.Material | undefined;
  relMatrix: THREE.Matrix4;
  worldBox: THREE.Box3;
  worldCenter: THREE.Vector3;
  worldSize: THREE.Vector3;
  triangles: number;
  colorHex: number;
  roughness: number;
  metalness: number;
}

interface ComponentCluster {
  key: string;
  label: string;
  isGenericLabel: boolean;
  isPcbSubstrate: boolean;
  entries: RawMeshEntry[];
  box: THREE.Box3;
  center: THREE.Vector3;
  size: THREE.Vector3;
  totalTriangles: number;
}

function unwrapSceneContainer(root: THREE.Object3D): THREE.Object3D {
  let curr = root;
  while (curr.children.length === 1) {
    const child = curr.children[0]!;
    if ((child as any).isMesh) break;
    curr = child;
  }
  return curr;
}

function boxesTouchOrOverlap(a: THREE.Box3, b: THREE.Box3, tol: number): boolean {
  return (
    a.min.x - tol <= b.max.x && a.max.x + tol >= b.min.x &&
    a.min.y - tol <= b.max.y && a.max.y + tol >= b.min.y &&
    a.min.z - tol <= b.max.z && a.max.z + tol >= b.min.z
  );
}

function computePlanarOverlapCount(a: THREE.Box3, b: THREE.Box3, tol: number): number {
  let sharedAxes = 0;
  const axes: Array<'x' | 'y' | 'z'> = ['x', 'y', 'z'];
  for (const ax of axes) {
    const spanA = Math.max(a.max[ax] - a.min[ax], 1e-4);
    const spanB = Math.max(b.max[ax] - b.min[ax], 1e-4);
    const overlap = Math.min(a.max[ax], b.max[ax]) - Math.max(a.min[ax], b.min[ax]);
    if (overlap + tol >= Math.min(spanA, spanB) * 0.45) sharedAxes++;
  }
  return sharedAxes;
}

/**
 * Consolidates fragmented GLTF/STEP/OBJ leaf meshes (where a single component or CAD solid wall
 * is split into many individual face/panel/pin `THREE.Mesh` primitives) into unified component meshes.
 */
export function consolidateMcadSceneMeshes(root: THREE.Object3D): THREE.Mesh[] {
  root.updateMatrixWorld(true);

  const rawMeshes: THREE.Mesh[] = [];
  root.traverse((node: any) => {
    if (node.isMesh && node.geometry?.attributes?.position) {
      rawMeshes.push(node as THREE.Mesh);
    }
  });
  if (rawMeshes.length === 0) return [];

  const assemblyRoot = unwrapSceneContainer(root);

  // Fast path: keep direct-child CAD scenes with explicit component names 1-to-1
  const allDirectNamed =
    rawMeshes.length <= 64 &&
    rawMeshes.every(
      (m) =>
        (m.parent === root || m.parent === assemblyRoot) &&
        Boolean(m.name && m.name.trim()) &&
        !/^(?:mesh|face|primitive|prim|node|object)_?\d*$/i.test(m.name.trim())
    );
  if (allDirectNamed) return rawMeshes;

  const rootWorldInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const globalBox = new THREE.Box3();
  const entries: RawMeshEntry[] = [];

  for (const mesh of rawMeshes) {
    const geo = mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const worldBox = geo.boundingBox
      ? geo.boundingBox.clone().applyMatrix4(mesh.matrixWorld)
      : new THREE.Box3().setFromObject(mesh);
    const worldCenter = new THREE.Vector3();
    const worldSize = new THREE.Vector3();
    worldBox.getCenter(worldCenter);
    worldBox.getSize(worldSize);
    globalBox.union(worldBox);

    const relMatrix = new THREE.Matrix4().multiplyMatrices(rootWorldInverse, mesh.matrixWorld);
    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const anyMat = rawMat as any;

    entries.push({
      mesh, mat: rawMat, relMatrix, worldBox, worldCenter, worldSize,
      triangles: countGeoTriangles(geo),
      colorHex: anyMat?.color instanceof THREE.Color ? anyMat.color.getHex() : 0x94a3b8,
      roughness: typeof anyMat?.roughness === 'number' ? Math.min(anyMat.roughness, 0.55) : 0.42,
      metalness: typeof anyMat?.metalness === 'number' ? anyMat.metalness : 0.2,
    });
  }

  const globalSize = new THREE.Vector3();
  globalBox.getSize(globalSize);
  const globalDiag = Math.max(globalSize.length(), 1);

  const substrateBox = new THREE.Box3();
  let ecadRefCount = 0;
  for (const entry of entries) {
    let curr: THREE.Object3D | null = entry.mesh;
    while (curr && curr !== root) {
      if (extractEcadRefDesignator(curr.name)) { ecadRefCount++; break; }
      curr = curr.parent;
    }
  }

  if (ecadRefCount >= 2 || entries.length > 180) {
    for (const entry of entries) {
      if (
        entry.worldSize.x > globalSize.x * 0.6 &&
        entry.worldSize.z > globalSize.z * 0.6 &&
        entry.worldSize.y < Math.max(globalSize.x, globalSize.z) * 0.12
      ) {
        substrateBox.union(entry.worldBox);
      }
    }
  }
  const hasPcbSubstrate = !substrateBox.isEmpty();
  const substrateThickness = hasPcbSubstrate
    ? Math.max(substrateBox.max.y - substrateBox.min.y, globalDiag * 0.005)
    : 0;

  const clusterMap = new Map<string, ComponentCluster>();
  const addEntryToCluster = (
    key: string, label: string, isGenericLabel: boolean, isPcbSubstrate: boolean, entry: RawMeshEntry
  ) => {
    let cl = clusterMap.get(key);
    if (!cl) {
      cl = {
        key, label, isGenericLabel, isPcbSubstrate, entries: [],
        box: entry.worldBox.clone(), center: entry.worldCenter.clone(),
        size: entry.worldSize.clone(), totalTriangles: 0,
      };
      clusterMap.set(key, cl);
    } else {
      cl.box.union(entry.worldBox);
      cl.box.getCenter(cl.center);
      cl.box.getSize(cl.size);
    }
    cl.entries.push(entry);
    cl.totalTriangles += entry.triangles;
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const chain: THREE.Object3D[] = [];
    let curr: THREE.Object3D | null = entry.mesh;
    while (curr && curr !== assemblyRoot && curr !== root) {
      chain.push(curr);
      curr = curr.parent;
    }

    let refMatch: string | null = null;
    let pcbLayerMatch = false;
    for (let k = chain.length - 1; k >= 0; k--) {
      const nm = chain[k]!.name;
      if (!nm) continue;
      const ref = extractEcadRefDesignator(nm);
      if (ref) { refMatch = ref; break; }
      if (isPcbLayerNodeName(nm)) pcbLayerMatch = true;
    }

    if (refMatch) {
      addEntryToCluster(`ref:${refMatch}`, refMatch, false, false, entry);
      continue;
    }

    if (hasPcbSubstrate) {
      const spansBoard = entry.worldSize.x > globalSize.x * 0.52 && entry.worldSize.z > globalSize.z * 0.52;
      const insideBoardThickness =
        entry.worldBox.max.y <= substrateBox.max.y + substrateThickness * 0.35 &&
        entry.worldBox.min.y >= substrateBox.min.y - substrateThickness * 0.35;
      if (pcbLayerMatch || spansBoard || insideBoardThickness) {
        addEntryToCluster('pcb:board', 'KiCad_Main_PCB', false, true, entry);
        continue;
      }
    }

    if (chain.length >= 2) {
      const topBranch = chain[chain.length - 1]!;
      const secondBranch = chain.length >= 3 ? chain[chain.length - 2]! : null;
      const useSecond =
        secondBranch && !(secondBranch as any).isMesh &&
        assemblyRoot.children.length <= 3 && !isGenericPrimitiveName(secondBranch.name);
      const branchNode = useSecond ? secondBranch! : topBranch;
      const rawLabel =
        branchNode.name?.trim() || entry.mesh.parent?.name?.trim() || entry.mesh.name?.trim() || `Component_${i + 1}`;
      addEntryToCluster(`branch:${branchNode.uuid}`, rawLabel, isGenericPrimitiveName(rawLabel), false, entry);
      continue;
    }

    const rawLabel = entry.mesh.name?.trim() || `Part_${i + 1}`;
    addEntryToCluster(`leaf:${entry.mesh.uuid}`, rawLabel, isGenericPrimitiveName(rawLabel), false, entry);
  }

  let clusters = Array.from(clusterMap.values());

  // Spatial Adjacency & Co-extensive Panel Merging (unifies top panel, side walls, inner/outer faces, pins)
  if (clusters.length > 1) {
    const touchTol = Math.max(globalDiag * 0.0035, 0.35);
    const parentIdx = clusters.map((_, idx) => idx);
    const findRoot = (x: number): number => {
      while (parentIdx[x] !== x) { parentIdx[x] = parentIdx[parentIdx[x]!]!; x = parentIdx[x]!; }
      return x;
    };

    const unionClusters = (a: number, b: number) => {
      const ra = findRoot(a), rb = findRoot(b);
      if (ra === rb) return;
      const ca = clusters[ra]!, cb = clusters[rb]!;
      const keepA =
        (!ca.isGenericLabel && cb.isGenericLabel) ||
        (ca.isGenericLabel === cb.isGenericLabel && ca.totalTriangles >= cb.totalTriangles);
      const dst = keepA ? ca : cb, src = keepA ? cb : ca;
      parentIdx[keepA ? rb : ra] = keepA ? ra : rb;
      dst.box.union(src.box);
      dst.box.getCenter(dst.center);
      dst.box.getSize(dst.size);
      dst.totalTriangles += src.totalTriangles;
      for (const e of src.entries) dst.entries.push(e);
    };

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const ri = findRoot(i), rj = findRoot(j);
        if (ri === rj) continue;
        const ci = clusters[ri]!, cj = clusters[rj]!;
        if (ci.isPcbSubstrate || cj.isPcbSubstrate) continue;
        if (!boxesTouchOrOverlap(ci.box, cj.box, touchTol)) continue;

        const sharedAxes = computePlanarOverlapCount(ci.box, cj.box, touchTol);
        const minDimI = Math.min(ci.size.x, ci.size.y, ci.size.z);
        const minDimJ = Math.min(cj.size.x, cj.size.y, cj.size.z);
        const isThinPanelOrFace =
          minDimI <= globalDiag * 0.025 || minDimJ <= globalDiag * 0.025 ||
          ci.totalTriangles <= 24 || cj.totalTriangles <= 24;
        const oneContainsOtherCenter = ci.box.containsPoint(cj.center) || cj.box.containsPoint(ci.center);

        if (oneContainsOtherCenter || sharedAxes >= 2 || (ci.isGenericLabel && cj.isGenericLabel && isThinPanelOrFace)) {
          unionClusters(ri, rj);
        }
      }
    }

    clusters = clusters.filter((_, idx) => findRoot(idx) === idx);

    const MAX_TARGET_CLUSTERS = 48;
    while (clusters.length > MAX_TARGET_CLUSTERS) {
      let bestA = -1, bestB = -1, bestScore = Infinity;
      for (let i = 0; i < clusters.length; i++) {
        const ci = clusters[i]!;
        if (ci.isPcbSubstrate) continue;
        for (let j = i + 1; j < clusters.length; j++) {
          const cj = clusters[j]!;
          if (cj.isPcbSubstrate) continue;
          const dist = ci.center.distanceTo(cj.center);
          const sameColorBonus = ci.entries[0]?.colorHex === cj.entries[0]?.colorHex ? 0.55 : 1.0;
          const genericBonus = ci.isGenericLabel && cj.isGenericLabel ? 0.5 : 1.2;
          const score = dist * sameColorBonus * genericBonus;
          if (score < bestScore) { bestScore = score; bestA = i; bestB = j; }
        }
      }
      if (bestA < 0 || bestB < 0) break;
      const ca = clusters[bestA]!, cb = clusters[bestB]!;
      ca.box.union(cb.box);
      ca.box.getCenter(ca.center);
      ca.box.getSize(ca.size);
      ca.totalTriangles += cb.totalTriangles;
      for (const e of cb.entries) ca.entries.push(e);
      clusters.splice(bestB, 1);
    }
  }

  const outMeshes: THREE.Mesh[] = [];
  let fallbackIdx = 1;

  for (const cl of clusters) {
    if (cl.entries.length === 0) continue;
    const geos: THREE.BufferGeometry[] = [];
    let weightedRoughness = 0, weightedMetalness = 0, totalWeight = 0;

    for (const entry of cl.entries) {
      const w = Math.max(entry.triangles, 1);
      weightedRoughness += entry.roughness * w;
      weightedMetalness += entry.metalness * w;
      totalWeight += w;
      geos.push(transformAndBakeVertexColorGeometry(entry.mesh.geometry, entry.relMatrix, entry.mat));
    }

    const mergedGeo = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
    if (geos.length > 1) for (const g of geos) g.dispose();
    if (!mergedGeo) continue;

    mergedGeo.computeBoundingBox();
    mergedGeo.computeBoundingSphere();

    const avgRough = totalWeight > 0 ? weightedRoughness / totalWeight : 0.42;
    const avgMetal = totalWeight > 0 ? weightedMetalness / totalWeight : 0.2;

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: Math.max(0.18, Math.min(avgRough, 0.58)),
      metalness: Math.max(0.05, Math.min(avgMetal, 0.78)),
      envMapIntensity: 1.15,
      side: cl.totalTriangles <= 120_000 ? THREE.DoubleSide : THREE.FrontSide,
    });

    const cleanName =
      cl.label && !WRAPPER_NODE_NAMES.has(cl.label.toUpperCase()) ? cl.label : `Component_${fallbackIdx++}`;
    const mergedMesh = new THREE.Mesh(mergedGeo, mat);
    mergedMesh.name = cleanName;
    mergedMesh.userData.dominantColorHex = cl.entries[0]?.colorHex ?? 0x94a3b8;
    outMeshes.push(mergedMesh);
  }

  while (root.children.length > 0) {
    const child = root.children[0]!;
    root.remove(child);
    child.traverse((n: any) => {
      if (n.geometry && typeof n.geometry.dispose === 'function') n.geometry.dispose();
      if (n.material) {
        const mats = Array.isArray(n.material) ? n.material : [n.material];
        mats.forEach((m: any) => m?.dispose?.());
      }
    });
  }

  for (const m of outMeshes) root.add(m);
  root.updateMatrixWorld(true);
  return outMeshes;
}
