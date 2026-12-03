import * as THREE from 'three';
import { consolidateMcadSceneMeshes } from './mcadPartGrouping';

export type McadDisplayMode = 'shaded-edges' | 'shaded' | 'translucent' | 'xray' | 'wireframe';

export interface McadPartMeta {
  id: string;
  name: string;
  box: THREE.Box3;
  localBox: THREE.Box3;
  center: THREE.Vector3;
  size: THREE.Vector3;
  basePosition: THREE.Vector3;
  explodeVector: THREE.Vector3;
  role: 'Top Shell' | 'Bottom Chassis' | 'PCB Assembly' | 'Fastener / Standoff' | 'Component';
  visible: boolean;
  isTopShell: boolean;
  isBottomShell: boolean;
  isPcb: boolean;
  mesh: THREE.Mesh;
}

export interface McadModelStats {
  group: THREE.Group;
  parts: Map<string, McadPartMeta>;
  partList: McadPartMeta[];
  assemblyBox: THREE.Box3;
  assemblySize: THREE.Vector3;
  assemblyCenter: THREE.Vector3;
  triangleCount: number;
  creaseEdgesSkipped: boolean;
}

const MAX_CREASE_EDGE_PARTS = 48;
const MAX_CREASE_EDGE_TRIS_PER_PART = 12_000;
const MAX_TOTAL_CREASE_EDGE_TRIS = 60_000;

let sharedEdgeMaterial: THREE.LineBasicMaterial | null = null;
function getSharedCadEdgeMaterial(): THREE.LineBasicMaterial {
  if (!sharedEdgeMaterial) {
    sharedEdgeMaterial = new THREE.LineBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
  }
  return sharedEdgeMaterial;
}

/**
 * Disposes geometries and materials from a Three.js subtree while preserving singleton shared edge material.
 */
export function disposeObject3D(
  root: THREE.Object3D | null | undefined,
  options?: { forceDisposeShared?: boolean }
): void {
  if (!root) return;
  const forceShared = Boolean(options?.forceDisposeShared);
  root.traverse((node: any) => {
    if (
      node.geometry &&
      typeof node.geometry.dispose === 'function' &&
      (forceShared || !node.geometry.userData?.__mcadSharedGeometry)
    ) {
      node.geometry.dispose();
    }
    if (node.material) {
      if (Array.isArray(node.material)) {
        node.material.forEach((m: any) => {
          if (m && m !== sharedEdgeMaterial && typeof m.dispose === 'function') {
            m.dispose();
          }
        });
      } else if (node.material !== sharedEdgeMaterial && typeof node.material.dispose === 'function') {
        node.material.dispose();
      }
    }
  });
}

function getMeshTriangleCount(mesh: THREE.Mesh): number {
  const geo = mesh.geometry;
  if (!geo) return 0;
  if (geo.index) return Math.floor(geo.index.count / 3);
  if (geo.attributes?.position) return Math.floor(geo.attributes.position.count / 3);
  return 0;
}

function classifyPartRole(
  lowerName: string,
  center: THREE.Vector3,
  assemblyCenter: THREE.Vector3,
  size: THREE.Vector3,
  assemblySize: THREE.Vector3
): McadPartMeta['role'] {
  if (/pcb|board|mainboard|kicad/.test(lowerName)) return 'PCB Assembly';
  if (/top|lid|cover|upper/.test(lowerName)) return 'Top Shell';
  if (/bottom|base|chassis|lower/.test(lowerName)) return 'Bottom Chassis';
  if (/standoff|screw|bolt|insert|nut|washer/.test(lowerName)) return 'Fastener / Standoff';
  const relY = center.y - assemblyCenter.y;
  const spanY = Math.max(assemblySize.y, 1);
  if (size.x > assemblySize.x * 0.45 && size.z > assemblySize.z * 0.45) {
    if (relY > spanY * 0.14) return 'Top Shell';
    if (relY < -spanY * 0.14) return 'Bottom Chassis';
  }
  return 'Component';
}

function createCadEdgeOverlay(mesh: THREE.Mesh): void {
  const hasExistingEdge = mesh.children.some((c) => c.userData?.isCadEdge);
  if (hasExistingEdge || !mesh.geometry) return;

  try {
    const edgeGeo = new THREE.EdgesGeometry(mesh.geometry, 26);
    const edges = new THREE.LineSegments(edgeGeo, getSharedCadEdgeMaterial());
    edges.userData.isCadEdge = true;
    edges.renderOrder = 2;
    edges.matrixAutoUpdate = false;
    edges.raycast = () => {};
    mesh.add(edges);
  } catch {}
}

function computeExplodeVector(
  role: McadPartMeta['role'],
  center: THREE.Vector3,
  assemblyCenter: THREE.Vector3,
  assemblySize: THREE.Vector3
): THREE.Vector3 {
  const vec = new THREE.Vector3();
  const rel = center.clone().sub(assemblyCenter);
  const radialXZ = new THREE.Vector3(rel.x, 0, rel.z);
  const hasRadial = radialXZ.lengthSq() > 1;
  if (hasRadial) radialXZ.normalize();

  const invSpanY = 1 / Math.max(assemblySize.y, 10);
  const normY = Math.max(-1, Math.min(1, rel.y * invSpanY * 2));

  if (role === 'Top Shell') {
    vec.set(radialXZ.x * 0.25, 1.25, radialXZ.z * 0.35);
  } else if (role === 'Bottom Chassis') {
    vec.set(0, 0, 0);
  } else if (role === 'PCB Assembly') {
    vec.set(0, 0.42, 0);
  } else if (role === 'Fastener / Standoff') {
    const radialScale = hasRadial ? 0.55 : 0;
    const vertical = normY >= 0 ? 0.35 : -0.15;
    vec.set(radialXZ.x * radialScale, vertical, radialXZ.z * radialScale);
  } else {
    const radialScale = hasRadial ? 0.82 : 0;
    vec.set(radialXZ.x * radialScale, 0.58 + Math.max(0, normY * 0.25), radialXZ.z * radialScale);
  }
  return vec;
}

/**
 * Analyzes, groups, and merges meshes in a loaded GLB/STL/OBJ/STEP model for ViewCube framing,
 * axial + radial exploded views, SolidWorks display modes, and fast Box3 picking.
 */
export function indexMcadModel(root: THREE.Object3D): McadModelStats {
  const parts = new Map<string, McadPartMeta>();
  const partList: McadPartMeta[] = [];
  const assemblyBox = new THREE.Box3();
  let triangleCount = 0;

  root.updateMatrixWorld(true);

  // Measure initial bounding box to detect meter-scaled GLTF/STEP exports (< 2.5 units) before merging
  const initialBox = new THREE.Box3();
  root.traverse((node: any) => {
    if (node.isMesh && node.geometry) {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      const b = node.geometry.boundingBox
        ? node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld)
        : new THREE.Box3().setFromObject(node);
      initialBox.union(b);
    }
  });

  if (!initialBox.isEmpty()) {
    const rawSize = new THREE.Vector3();
    initialBox.getSize(rawSize);
    const maxRawDim = Math.max(rawSize.x, rawSize.y, rawSize.z);
    if (maxRawDim > 0.0001 && maxRawDim < 2.5) {
      root.scale.multiplyScalar(1000);
      root.updateMatrixWorld(true);
    }
  }

  // Group and merge multi-primitive / face-split components into unified part meshes
  const collectedMeshes = consolidateMcadSceneMeshes(root);

  for (const node of collectedMeshes) {
    if (!node.geometry.boundingBox) {
      node.geometry.computeBoundingBox();
    }
    const box = node.geometry.boundingBox
      ? node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld)
      : new THREE.Box3().setFromObject(node);
    assemblyBox.union(box);
    triangleCount += getMeshTriangleCount(node);
  }

  if (assemblyBox.isEmpty()) {
    assemblyBox.set(new THREE.Vector3(-50, -30, -10), new THREE.Vector3(50, 30, 10));
  }

  const assemblySize = new THREE.Vector3();
  const assemblyCenter = new THREE.Vector3();
  assemblyBox.getSize(assemblySize);
  assemblyBox.getCenter(assemblyCenter);

  const allowCreaseEdgesGlobal =
    collectedMeshes.length <= MAX_CREASE_EDGE_PARTS &&
    triangleCount <= MAX_TOTAL_CREASE_EDGE_TRIS;
  let creaseEdgesSkipped = !allowCreaseEdgesGlobal;

  const usedNames = new Map<string, number>();

  collectedMeshes.forEach((node, idx) => {
    const baseLabel = (node.name || `Part_${idx + 1}`).trim() || `Part_${idx + 1}`;
    const count = (usedNames.get(baseLabel) || 0) + 1;
    usedNames.set(baseLabel, count);
    const uniqueName = count > 1 ? `${baseLabel} #${count}` : baseLabel;
    const partId = `part_${idx}_${uniqueName}`;

    node.userData.mcadPartId = partId;
    node.userData.mcadPartName = uniqueName;
    node.castShadow = false;
    node.receiveShadow = false;

    const localBox = node.geometry.boundingBox
      ? node.geometry.boundingBox.clone()
      : new THREE.Box3().setFromObject(node);
    const box = localBox.clone().applyMatrix4(node.matrixWorld);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const meshTris = getMeshTriangleCount(node);

    if (node.material) {
      const srcMat = Array.isArray(node.material) ? node.material[0]! : node.material;
      const cloned = srcMat.clone() as THREE.MeshStandardMaterial;
      if ((cloned as any).isMeshStandardMaterial || (cloned as any).isMeshPhysicalMaterial) {
        if (cloned.envMapIntensity === undefined || cloned.envMapIntensity < 1.0) {
          cloned.envMapIntensity = 1.15;
        }
        if (typeof cloned.roughness === 'number' && cloned.roughness > 0.85) {
          cloned.roughness = 0.48;
        }
      }
      cloned.polygonOffset = true;
      cloned.polygonOffsetFactor = 1;
      cloned.polygonOffsetUnits = 1;
      node.material = cloned;

      node.userData.baseColorHex = cloned.color ? cloned.color.getHex() : 0xffffff;
      node.userData.baseVertexColors = Boolean(cloned.vertexColors);
      node.userData.baseRoughness = typeof cloned.roughness === 'number' ? cloned.roughness : 0.42;
      node.userData.baseMetalness = typeof cloned.metalness === 'number' ? cloned.metalness : 0.22;
      node.userData.baseOpacity = typeof cloned.opacity === 'number' ? cloned.opacity : 1.0;
      node.userData.baseTransparent = Boolean(cloned.transparent);
      node.userData.baseEmissiveHex = cloned.emissive ? cloned.emissive.getHex() : 0x000000;
      node.userData.baseEmissiveIntensity =
        typeof cloned.emissiveIntensity === 'number' ? cloned.emissiveIntensity : 0;
    }

    if (allowCreaseEdgesGlobal && meshTris <= MAX_CREASE_EDGE_TRIS_PER_PART) {
      createCadEdgeOverlay(node);
    } else if (meshTris > MAX_CREASE_EDGE_TRIS_PER_PART) {
      creaseEdgesSkipped = true;
    }

    node.matrixAutoUpdate = false;
    node.updateMatrix();
    node.updateMatrixWorld(false);

    const lower = baseLabel.toLowerCase();
    const role = classifyPartRole(lower, center, assemblyCenter, size, assemblySize);
    const isTopShell = role === 'Top Shell';
    const isBottomShell = role === 'Bottom Chassis';
    const isPcb = role === 'PCB Assembly';
    const explodeVector = computeExplodeVector(role, center, assemblyCenter, assemblySize);

    const meta: McadPartMeta = {
      id: partId,
      name: uniqueName,
      box,
      localBox,
      center,
      size,
      basePosition: node.position.clone(),
      explodeVector,
      role,
      visible: true,
      isTopShell,
      isBottomShell,
      isPcb,
      mesh: node,
    };

    parts.set(partId, meta);
    parts.set(uniqueName, meta);
    partList.push(meta);
  });

  const group = new THREE.Group();
  group.add(root);

  return {
    group,
    parts,
    partList,
    assemblyBox,
    assemblySize,
    assemblyCenter,
    triangleCount: Math.round(triangleCount),
    creaseEdgesSkipped,
  };
}

function applySinglePartVisualState(
  meta: McadPartMeta,
  mode: McadDisplayMode,
  selectedPartId: string | null,
  hoveredPartId: string | null,
  spotlight: boolean
): void {
  const mesh = meta.mesh;
  const mat = mesh.material as THREE.MeshStandardMaterial;
  if (!mat) return;

  const isSelected = meta.id === selectedPartId;
  const isHovered = meta.id === hoveredPartId && !isSelected;
  const isOuterShell = meta.isTopShell || meta.isBottomShell;
  const showEdges = mode === 'shaded-edges' || mode === 'translucent' || mode === 'xray' || isSelected;

  for (let i = 0; i < mesh.children.length; i++) {
    const child = mesh.children[i]!;
    if (child.userData?.isCadEdge) {
      if (spotlight && selectedPartId) {
        child.visible = isSelected;
      } else {
        child.visible = mode === 'shaded-edges' || mode === 'translucent' || mode === 'xray' || isSelected;
      }
    }
  }

  const prevTransparent = mat.transparent;
  const prevWireframe = mat.wireframe;
  const prevVertexColors = mat.vertexColors;

  mat.polygonOffset = showEdges;
  mat.polygonOffsetFactor = showEdges ? 1 : 0;
  mat.polygonOffsetUnits = showEdges ? 1 : 0;

  if (spotlight && selectedPartId) {
    if (isSelected) {
      mat.wireframe = false;
      mat.transparent = false;
      mat.opacity = 1.0;
      mat.depthWrite = true;
    } else {
      mat.wireframe = false;
      mat.transparent = true;
      mat.opacity = 0.16;
      mat.depthWrite = false;
    }
  } else {
    mat.wireframe = mode === 'wireframe';
    if (mode === 'translucent' && isOuterShell && !isSelected) {
      // Frosted translucent enclosure shells while internal PCB, standoffs & components stay 100% solid
      mat.transparent = true;
      mat.opacity = 0.26;
      mat.depthWrite = false;
    } else if (mode === 'xray' && isOuterShell && !isSelected) {
      mat.transparent = true;
      mat.opacity = 0.18;
      mat.depthWrite = false;
    } else if (mode === 'xray' && !isPcbLike(meta) && !isSelected) {
      mat.transparent = true;
      mat.opacity = 0.36;
      mat.depthWrite = false;
    } else {
      mat.transparent = Boolean(mesh.userData.baseTransparent);
      mat.opacity = typeof mesh.userData.baseOpacity === 'number' ? mesh.userData.baseOpacity : 1.0;
      mat.depthWrite = !mat.transparent;
    }
  }

  // Selection & hover color highlighting: in spotlight mode keep selected part completely normal
  // while surrounding parts turn smoothly transparent; outside spotlight tint selected part sky-blue.
  if (isSelected && !spotlight) {
    mat.vertexColors = false;
    if (mat.color) {
      mat.color.setHex(0x38bdf8);
    }
    if (typeof mat.roughness === 'number') mat.roughness = 0.26;
    if (typeof mat.metalness === 'number') mat.metalness = 0.12;
    if (mat.emissive) {
      mat.emissive.setHex(0x0284c7);
      mat.emissiveIntensity = 0.55;
    }
  } else if (isHovered) {
    mat.vertexColors = Boolean(mesh.userData.baseVertexColors);
    if (mat.color) {
      mat.color.setHex(mesh.userData.baseColorHex ?? 0xffffff);
    }
    if (typeof mat.roughness === 'number') mat.roughness = mesh.userData.baseRoughness ?? 0.42;
    if (typeof mat.metalness === 'number') mat.metalness = mesh.userData.baseMetalness ?? 0.22;
    if (mat.emissive) {
      mat.emissive.setHex(0x38bdf8);
      mat.emissiveIntensity = 0.34;
    }
  } else {
    mat.vertexColors = Boolean(mesh.userData.baseVertexColors);
    if (mat.color) {
      mat.color.setHex(mesh.userData.baseColorHex ?? 0xffffff);
    }
    if (typeof mat.roughness === 'number') mat.roughness = mesh.userData.baseRoughness ?? 0.42;
    if (typeof mat.metalness === 'number') mat.metalness = mesh.userData.baseMetalness ?? 0.22;
    if (mat.emissive) {
      mat.emissive.setHex(mesh.userData.baseEmissiveHex ?? 0x000000);
      mat.emissiveIntensity = mesh.userData.baseEmissiveIntensity ?? 0;
    }
  }

  // Only recompile material shader when shader-define flags actually change
  if (
    mat.transparent !== prevTransparent ||
    mat.wireframe !== prevWireframe ||
    mat.vertexColors !== prevVertexColors
  ) {
    mat.needsUpdate = true;
  }
}

/**
 * Applies SolidWorks display mode + selection/hover highlight cleanly across all parts.
 */
export function applyMcadVisualState(
  stats: McadModelStats | null,
  mode: McadDisplayMode,
  selectedPartId: string | null,
  hoveredPartId: string | null,
  spotlight: boolean = false
): void {
  if (!stats) return;
  for (let i = 0; i < stats.partList.length; i++) {
    applySinglePartVisualState(
      stats.partList[i]!,
      mode,
      selectedPartId,
      hoveredPartId,
      spotlight
    );
  }
}

/**
 * Fast O(1) hover transition updater — updates only the previous and newly hovered parts
 * without touching all other parts in the assembly.
 */
export function updateMcadHoverVisualState(
  stats: McadModelStats | null,
  prevHoveredPartId: string | null,
  nextHoveredPartId: string | null,
  mode: McadDisplayMode,
  selectedPartId: string | null,
  spotlight: boolean = false
): void {
  if (!stats || prevHoveredPartId === nextHoveredPartId) return;
  if (prevHoveredPartId) {
    const prevPart = stats.parts.get(prevHoveredPartId);
    if (prevPart) {
      applySinglePartVisualState(prevPart, mode, selectedPartId, nextHoveredPartId, spotlight);
    }
  }
  if (nextHoveredPartId) {
    const nextPart = stats.parts.get(nextHoveredPartId);
    if (nextPart) {
      applySinglePartVisualState(nextPart, mode, selectedPartId, nextHoveredPartId, spotlight);
    }
  }
}

function isPcbLike(meta: McadPartMeta): boolean {
  return meta.isPcb || meta.role === 'Component';
}
