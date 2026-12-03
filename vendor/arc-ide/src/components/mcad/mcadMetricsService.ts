import * as THREE from 'three';
import type { McadModelStats } from './mcadMeshBatcher';

export interface McadMaterialWeight {
  material: string;
  density_g_cm3: number;
  mass_g: number;
}

export interface McadMeshMetrics {
  triangle_count: number;
  surface_area_mm2: number;
  volume_mm3: number;
  bounding_box_min: [number, number, number];
  bounding_box_max: [number, number, number];
  dimensions_mm: [number, number, number];
  center_of_mass_mm: [number, number, number];
  open_boundary_edges: number;
  non_manifold_edges: number;
  is_watertight: boolean;
  material_weights: McadMaterialWeight[];
}

export const MCAD_MATERIAL_DENSITIES: ReadonlyArray<{ material: string; density: number }> = [
  { material: 'PLA', density: 1.24 },
  { material: 'PETG', density: 1.27 },
  { material: 'ABS', density: 1.04 },
  { material: 'PA12 Nylon', density: 1.01 },
  { material: 'Al 6061', density: 2.7 },
];

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Pure TypeScript fallback implementing the exact same divergence-theorem volume, surface area,
 * COM, and quantized edge manifold check as Rust `mcad_analyze_mesh_metrics` (used when running
 * in pure browser mode or Jest unit tests outside Tauri).
 */
export function computeMeshMetricsPureTs(
  positions: ArrayLike<number>,
  indices?: ArrayLike<number> | null
): McadMeshMetrics {
  const posLen = positions.length;
  if (posLen < 9 || posLen % 3 !== 0) {
    throw new Error('Invalid vertex position buffer for mesh analysis');
  }
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(posLen / 9);
  if (triCount <= 0) {
    throw new Error('Mesh contains zero triangles');
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  let totalArea = 0;
  let signedVol6 = 0;
  let volCx = 0;
  let volCy = 0;
  let volCz = 0;
  let areaCx = 0;
  let areaCy = 0;
  let areaCz = 0;

  const checkManifold = triCount <= 35_000;
  const edgeCounts = checkManifold ? new Map<string, number>() : null;

  const qKey = (x: number, y: number, z: number) =>
    `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;

  const addEdge = (k1: string, k2: string) => {
    if (!edgeCounts || k1 === k2) return;
    const edgeKey = k1 <= k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
    edgeCounts.set(edgeKey, (edgeCounts.get(edgeKey) || 0) + 1);
  };

  for (let t = 0; t < triCount; t++) {
    const ia = indices ? Number(indices[t * 3]!) : t * 3;
    const ib = indices ? Number(indices[t * 3 + 1]!) : t * 3 + 1;
    const ic = indices ? Number(indices[t * 3 + 2]!) : t * 3 + 2;

    const aBase = ia * 3;
    const bBase = ib * 3;
    const cBase = ic * 3;
    if (aBase + 2 >= posLen || bBase + 2 >= posLen || cBase + 2 >= posLen) continue;

    const ax = Number(positions[aBase]);
    const ay = Number(positions[aBase + 1]);
    const az = Number(positions[aBase + 2]);
    const bx = Number(positions[bBase]);
    const by = Number(positions[bBase + 1]);
    const bz = Number(positions[bBase + 2]);
    const cx = Number(positions[cBase]);
    const cy = Number(positions[cBase + 1]);
    const cz = Number(positions[cBase + 2]);

    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue;

    if (ax < minX) minX = ax;
    if (bx < minX) minX = bx;
    if (cx < minX) minX = cx;
    if (ay < minY) minY = ay;
    if (by < minY) minY = by;
    if (cy < minY) minY = cy;
    if (az < minZ) minZ = az;
    if (bz < minZ) minZ = bz;
    if (cz < minZ) minZ = cz;

    if (ax > maxX) maxX = ax;
    if (bx > maxX) maxX = bx;
    if (cx > maxX) maxX = cx;
    if (ay > maxY) maxY = ay;
    if (by > maxY) maxY = by;
    if (cy > maxY) maxY = cy;
    if (az > maxZ) maxZ = az;
    if (bz > maxZ) maxZ = bz;
    if (cz > maxZ) maxZ = cz;

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const crossX = aby * acz - abz * acy;
    const crossY = abz * acx - abx * acz;
    const crossZ = abx * acy - aby * acx;
    const area = 0.5 * Math.hypot(crossX, crossY, crossZ);
    totalArea += area;
    areaCx += area * ((ax + bx + cx) / 3);
    areaCy += area * ((ay + by + cy) / 3);
    areaCz += area * ((az + bz + cz) / 3);

    const bcX = by * cz - bz * cy;
    const bcY = bz * cx - bx * cz;
    const bcZ = bx * cy - by * cx;
    const v6 = ax * bcX + ay * bcY + az * bcZ;
    signedVol6 += v6;
    volCx += v6 * (ax + bx + cx) * 0.25;
    volCy += v6 * (ay + by + cy) * 0.25;
    volCz += v6 * (az + bz + cz) * 0.25;

    if (edgeCounts) {
      const ka = qKey(ax, ay, az);
      const kb = qKey(bx, by, bz);
      const kc = qKey(cx, cy, cz);
      addEdge(ka, kb);
      addEdge(kb, kc);
      addEdge(kc, ka);
    }
  }

  const volumeMm3 = Math.abs(signedVol6 / 6);
  const com: [number, number, number] =
    Math.abs(signedVol6) > 1e-6
      ? [round3(volCx / signedVol6), round3(volCy / signedVol6), round3(volCz / signedVol6)]
      : totalArea > 1e-6
        ? [round3(areaCx / totalArea), round3(areaCy / totalArea), round3(areaCz / totalArea)]
        : [round3((minX + maxX) * 0.5), round3((minY + maxY) * 0.5), round3((minZ + maxZ) * 0.5)];

  let openBoundaryEdges = 0;
  let nonManifoldEdges = 0;
  if (edgeCounts) {
    for (const cnt of edgeCounts.values()) {
      if (cnt === 1) openBoundaryEdges++;
      else if (cnt > 2) nonManifoldEdges++;
    }
  }

  const volCm3 = volumeMm3 / 1000;
  return {
    triangle_count: triCount,
    surface_area_mm2: round3(totalArea),
    volume_mm3: round3(volumeMm3),
    bounding_box_min: [round3(minX), round3(minY), round3(minZ)],
    bounding_box_max: [round3(maxX), round3(maxY), round3(maxZ)],
    dimensions_mm: [round3(maxX - minX), round3(maxY - minY), round3(maxZ - minZ)],
    center_of_mass_mm: com,
    open_boundary_edges: openBoundaryEdges,
    non_manifold_edges: nonManifoldEdges,
    is_watertight: checkManifold && openBoundaryEdges === 0 && nonManifoldEdges === 0 && volumeMm3 > 1e-4,
    material_weights: MCAD_MATERIAL_DENSITIES.map((m) => ({
      material: m.material,
      density_g_cm3: m.density,
      mass_g: round3(volCm3 * m.density),
    })),
  };
}

/**
 * Extracts world-space triangle vertex & index arrays for either a single part or the full visible assembly.
 */
export function extractWorldSpaceTriangleBuffers(
  stats: McadModelStats,
  targetPartId?: string | null
): { positions: Float32Array; indices: Uint32Array } | null {
  stats.group.updateMatrixWorld(true);
  const parts = targetPartId
    ? stats.partList.filter((p) => p.id === targetPartId)
    : stats.partList.filter((p) => p.mesh.visible);

  if (parts.length === 0) return null;

  // Pass 1: exact vertex/index counts so typed arrays are pre-allocated once with zero reallocation
  const included: typeof parts = [];
  let totalVerts = 0;
  let totalIndices = 0;
  for (const part of parts) {
    const geo = part.mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr || posAttr.count === 0) continue;
    if (totalVerts + posAttr.count > 150_000) break;
    included.push(part);
    totalVerts += posAttr.count;
    totalIndices += geo.index ? geo.index.count : posAttr.count;
  }

  if (totalVerts < 3 || totalIndices < 3) return null;

  const positions = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);
  const v = new THREE.Vector3();
  let vertOffset = 0;
  let posWrite = 0;
  let idxWrite = 0;

  for (const part of included) {
    const geo = part.mesh.geometry;
    const posAttr = geo.attributes.position;
    const matWorld = part.mesh.matrixWorld;

    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(matWorld);
      positions[posWrite++] = v.x;
      positions[posWrite++] = v.y;
      positions[posWrite++] = v.z;
    }

    if (geo.index) {
      const idx = geo.index;
      for (let i = 0; i < idx.count; i++) {
        indices[idxWrite++] = vertOffset + idx.getX(i);
      }
    } else {
      for (let i = 0; i < posAttr.count; i++) {
        indices[idxWrite++] = vertOffset + i;
      }
    }

    vertOffset += posAttr.count;
  }

  return { positions, indices };
}

/**
 * Packs vertex positions (Float32Array) and indices (Uint32Array) into a compact little-endian
 * binary frame: [posFloatCount: u32 LE][idxCount: u32 LE][f32... positions][u32... indices]
 * for zero-JSON Tauri raw binary IPC transfer.
 */
export function packMeshMetricsBinaryPayload(
  positions: ArrayLike<number>,
  indices?: ArrayLike<number> | null
): Uint8Array {
  const posArr = positions instanceof Float32Array ? positions : Float32Array.from(positions);
  const idxArr = indices
    ? (indices instanceof Uint32Array ? indices : Uint32Array.from(indices))
    : new Uint32Array(0);

  const posByteLen = posArr.byteLength;
  const idxByteLen = idxArr.byteLength;
  const out = new Uint8Array(8 + posByteLen + idxByteLen);
  const header = new DataView(out.buffer, out.byteOffset, 8);
  header.setUint32(0, posArr.length, true);
  header.setUint32(4, idxArr.length, true);

  out.set(new Uint8Array(posArr.buffer, posArr.byteOffset, posByteLen), 8);
  if (idxByteLen > 0) {
    out.set(new Uint8Array(idxArr.buffer, idxArr.byteOffset, idxByteLen), 8 + posByteLen);
  }
  return out;
}

/**
 * Analyzes assembly or selected part via native Rust `mcad_analyze_mesh_metrics` (zero-copy binary IPC,
 * with exact pure-TS fallback).
 */
export async function analyzeMcadMetrics(
  stats: McadModelStats | null,
  targetPartId?: string | null
): Promise<McadMeshMetrics | null> {
  if (!stats) return null;
  const extracted = extractWorldSpaceTriangleBuffers(stats, targetPartId);
  if (!extracted) return null;

  const isTauri =
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

  if (isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const packed = packMeshMetricsBinaryPayload(extracted.positions, extracted.indices);
      return await invoke<McadMeshMetrics>('mcad_analyze_mesh_metrics', packed);
    } catch {
      // Fallback safely to identical TS computation if IPC payload hits any transient boundary
    }
  }

  return computeMeshMetricsPureTs(extracted.positions, extracted.indices);
}
