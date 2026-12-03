import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { convertStepToViewerAsset } from '../../services/tools/executor/mcp/mcadScriptSecurity';
import type { CameraPreset, McadProjectionMode } from './Mcad3DViewer';
import { disposeObject3D, type McadModelStats } from './mcadMeshBatcher';
import { CadAssetByteLruCache } from './mcadVisualHarness';

import { createIndustrialShowcaseAssembly } from './mcadShowcaseAssembly';
export type SnapFeatureType = 'vertex' | 'midpoint' | 'edge' | 'surface';

export const isSoftwareGl = (() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const r = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      return /swiftshader|llvmpipe|software|microsoft basic render/i.test(r);
    }
  } catch {}
  return false;
})();

export const INTERACTIVE_DPR = isSoftwareGl
  ? 0.8
  : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 1.35);

export const SETTLED_DPR = isSoftwareGl
  ? 1.0
  : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2.0);

/** Binary envelope header returned by Rust mcad_read_cad_asset(envelope=true):
 *  [0]: status (0 = UNCHANGED, 1 = DATA)
 *  [1..9]: mtime_ms (u64 LE)
 *  [9..17]: size_bytes (u64 LE)
 *  [17..]: raw file payload (only when status === 1)
 */
export const CAD_ENVELOPE_HEADER_LEN = 17;
export const CAD_STL_BUFFERS_HEADER_LEN = 24;

export interface ParsedCadEnvelope {
  isEnvelope: boolean;
  unchanged: boolean;
  stlBuffers?: { vertexCount: number; positions: Float32Array; normals: Float32Array };
  mtimeMs: number;
  sizeBytes: number;
  payload: ArrayBuffer;
}

export function buildStlBufferGeometryFromRustBuffers(
  positions: Float32Array,
  normals: Float32Array
): THREE.BufferGeometry {
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) positions[i] = 0;
  }
  for (let i = 0; i < normals.length; i++) {
    if (!Number.isFinite(normals[i])) normals[i] = 0;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export function parseCadEnvelopeResponse(raw: ArrayBuffer): ParsedCadEnvelope {
  if (raw.byteLength < CAD_ENVELOPE_HEADER_LEN) {
    return {
      isEnvelope: false,
      unchanged: false,
      mtimeMs: 0,
      sizeBytes: raw.byteLength,
      payload: raw,
    };
  }
  const view = new DataView(raw);
  const status = view.getUint8(0);
  const readU64Le = (offset: number): number => {
    const lo = view.getUint32(offset, true);
    const hi = view.getUint32(offset + 4, true);
    return hi * 4294967296 + lo;
  };
  const mtimeMs = readU64Le(1);
  const sizeBytes = readU64Le(9);

  if (status === 0 && raw.byteLength === CAD_ENVELOPE_HEADER_LEN) {
    return {
      isEnvelope: true,
      unchanged: true,
      mtimeMs,
      sizeBytes,
      payload: new ArrayBuffer(0),
    };
  }
  if (status === 1 && raw.byteLength === CAD_ENVELOPE_HEADER_LEN + sizeBytes) {
    return {
      isEnvelope: true,
      unchanged: false,
      mtimeMs,
      sizeBytes,
      payload: raw.slice(CAD_ENVELOPE_HEADER_LEN),
    };
  }
  if (status === 2 && raw.byteLength >= CAD_STL_BUFFERS_HEADER_LEN) {
    const vertexCount = view.getUint32(20, true);
    const floatCount = vertexCount * 3;
    const expectedBytes = CAD_STL_BUFFERS_HEADER_LEN + floatCount * 8;
    if (vertexCount > 0 && raw.byteLength === expectedBytes) {
      // Zero-copy 8-byte aligned typed-array views directly over the Tauri ArrayBuffer!
      const positions = new Float32Array(raw, CAD_STL_BUFFERS_HEADER_LEN, floatCount);
      const normals = new Float32Array(raw, CAD_STL_BUFFERS_HEADER_LEN + floatCount * 4, floatCount);
      return {
        isEnvelope: true,
        unchanged: false,
        stlBuffers: { vertexCount, positions, normals },
        mtimeMs,
        sizeBytes,
        payload: raw,
      };
    }
  }

  return {
    isEnvelope: false,
    unchanged: false,
    mtimeMs: 0,
    sizeBytes: raw.byteLength,
    payload: raw,
  };
}

interface CadBinaryMeta {
  mtimeMs: number;
  sizeBytes: number;
}

const CAD_BINARY_CACHE = new CadAssetByteLruCache(16, 96 * 1024 * 1024);
const CAD_BINARY_META = new Map<string, CadBinaryMeta>();
const IN_FLIGHT_CAD_LOADS = new Map<string, Promise<ArrayBuffer>>();

function markTemplateGeometriesShared(root: THREE.Object3D): void {
  root.traverse((node: any) => {
    if (node.isMesh && node.geometry) {
      node.geometry.userData = { ...(node.geometry.userData || {}), __mcadSharedGeometry: true };
    }
  });
}

function cloneParsedCadTemplate(template: THREE.Object3D): THREE.Object3D {
  const cloned = template.clone(true);
  // Clone lightweight Material wrappers so per-viewport highlight/xray/section state never mutates the cached template,
  // while keeping immutable BufferGeometry buffers shared across instances for instant (<2ms) reloads.
  cloned.traverse((node: any) => {
    if (node.isMesh && node.material) {
      if (Array.isArray(node.material)) {
        node.material = node.material.map((m: THREE.Material) => m.clone());
      } else if (typeof node.material.clone === 'function') {
        node.material = node.material.clone();
      }
    }
  });
  return cloned;
}

class CadParsedSceneLruCache {
  private readonly store = new Map<string, { path: string; root: THREE.Object3D }>();

  constructor(private readonly maxEntries: number = 8) {}

  getClone(key: string): THREE.Object3D | undefined {
    const existing = this.store.get(key);
    if (!existing) return undefined;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, existing);
    return cloneParsedCadTemplate(existing.root);
  }

  set(key: string, path: string, root: THREE.Object3D): void {
    const prev = this.store.get(key);
    if (prev) {
      disposeObject3D(prev.root, { forceDisposeShared: true });
      this.store.delete(key);
    }
    markTemplateGeometriesShared(root);
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldest) disposeObject3D(oldest.root, { forceDisposeShared: true });
    }
    this.store.set(key, { path, root });
  }

  deleteByPath(path: string): void {
    for (const [k, entry] of Array.from(this.store.entries())) {
      if (entry.path === path) {
        this.store.delete(k);
        disposeObject3D(entry.root, { forceDisposeShared: true });
      }
    }
  }

  clear(): void {
    for (const entry of this.store.values()) {
      disposeObject3D(entry.root, { forceDisposeShared: true });
    }
    this.store.clear();
  }

  stats(): { entries: number; maxEntries: number } {
    return { entries: this.store.size, maxEntries: this.maxEntries };
  }
}

const PARSED_SCENE_CACHE = new CadParsedSceneLruCache(8);

export interface SavedMcadViewportState {
  position: [number, number, number];
  target: [number, number, number];
  projectionMode: McadProjectionMode;
  orthoZoom: number;
  savedAt: number;
}

const VIEWPORT_POSE_CACHE = new Map<string, SavedMcadViewportState>();
const MAX_SAVED_VIEWPORT_POSES = 16;

export function saveMcadViewportState(modelKey: string, state: SavedMcadViewportState): void {
  if (!modelKey) return;
  VIEWPORT_POSE_CACHE.delete(modelKey);
  while (VIEWPORT_POSE_CACHE.size >= MAX_SAVED_VIEWPORT_POSES) {
    const oldest = VIEWPORT_POSE_CACHE.keys().next().value;
    if (oldest === undefined) break;
    VIEWPORT_POSE_CACHE.delete(oldest);
  }
  VIEWPORT_POSE_CACHE.set(modelKey, state);
}

export function getMcadViewportState(modelKey: string): SavedMcadViewportState | undefined {
  return VIEWPORT_POSE_CACHE.get(modelKey);
}

export function clearMcadViewportState(modelKey?: string): void {
  if (modelKey) {
    VIEWPORT_POSE_CACHE.delete(modelKey);
  } else {
    VIEWPORT_POSE_CACHE.clear();
  }
}

/**
 * Starter enclosure + PCB preview shown cleanly before any custom CAD file is loaded.
 */
export function createStarterEnclosure(): THREE.Group {
  return createIndustrialShowcaseAssembly();
}

export function invalidateCadBinaryCache(filePath?: string): void {
  if (filePath) {
    CAD_BINARY_CACHE.delete(filePath);
    CAD_BINARY_META.delete(filePath);
    IN_FLIGHT_CAD_LOADS.delete(filePath);
    PARSED_SCENE_CACHE.deleteByPath(filePath);
  } else {
    CAD_BINARY_CACHE.clear();
    CAD_BINARY_META.clear();
    IN_FLIGHT_CAD_LOADS.clear();
    PARSED_SCENE_CACHE.clear();
  }
}

export function getCadBinaryCacheStats() {
  return CAD_BINARY_CACHE.stats();
}

export function getCadParsedCacheStats() {
  return PARSED_SCENE_CACHE.stats();
}

export async function readCadBinaryPayload(filePath: string): Promise<ArrayBuffer> {
  const isRemoteOrBlob = /^(?:blob:|https?:|data:|asset:)/i.test(filePath);
  const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);

  if (!isRemoteOrBlob) {
    const pending = IN_FLIGHT_CAD_LOADS.get(filePath);
    if (pending) return await pending;

    // Outside Tauri (browser/tests), serve directly from bounded LRU without copying
    if (!hasTauri) {
      const cached = CAD_BINARY_CACHE.get(filePath);
      if (cached) return cached;
    }
  }

  const fetchPayload = async (): Promise<ArrayBuffer> => {
    if (isRemoteOrBlob) {
      const res = await fetch(filePath);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading CAD asset`);
      return await res.arrayBuffer();
    }

    if (hasTauri) {
      const cachedBuf = CAD_BINARY_CACHE.get(filePath);
      const cachedMeta = CAD_BINARY_META.get(filePath);
      try {
        const raw = await invoke<ArrayBuffer>('mcad_read_cad_asset', {
          path: filePath,
          envelope: true,
          ifModifiedSinceMs: cachedBuf && cachedMeta && cachedMeta.mtimeMs > 0 ? cachedMeta.mtimeMs : undefined,
          ifSizeBytes: cachedBuf && cachedMeta ? cachedMeta.sizeBytes : undefined,
        });
        if (raw && raw.byteLength > 0) {
          const parsed = parseCadEnvelopeResponse(raw);
          if (parsed.isEnvelope) {
            if (parsed.unchanged && cachedBuf) {
              return cachedBuf;
            }
            if (
              cachedMeta &&
              (cachedMeta.mtimeMs !== parsed.mtimeMs || cachedMeta.sizeBytes !== parsed.sizeBytes)
            ) {
              PARSED_SCENE_CACHE.deleteByPath(filePath);
            }
            CAD_BINARY_META.set(filePath, {
              mtimeMs: parsed.mtimeMs,
              sizeBytes: parsed.sizeBytes,
            });
            CAD_BINARY_CACHE.set(filePath, parsed.payload);
            return parsed.payload;
          }
          // Legacy raw byte stream from pre-envelope backend
          CAD_BINARY_META.set(filePath, { mtimeMs: 0, sizeBytes: raw.byteLength });
          CAD_BINARY_CACHE.set(filePath, raw);
          return raw;
        }
      } catch {}

      try {
        const buf = await invoke<ArrayBuffer>('ecad_read_binary_file', { path: filePath });
        if (buf && buf.byteLength > 0) {
          CAD_BINARY_META.set(filePath, { mtimeMs: 0, sizeBytes: buf.byteLength });
          CAD_BINARY_CACHE.set(filePath, buf);
          return buf;
        }
      } catch {}

      const url = convertFileSrc(filePath);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed reading local CAD file (${res.status})`);
      const buf = await res.arrayBuffer();
      CAD_BINARY_META.set(filePath, { mtimeMs: 0, sizeBytes: buf.byteLength });
      CAD_BINARY_CACHE.set(filePath, buf);
      return buf;
    }

    const res = await fetch(filePath);
    if (!res.ok) throw new Error(`Failed fetching CAD file (${res.status})`);
    const buf = await res.arrayBuffer();
    CAD_BINARY_META.set(filePath, { mtimeMs: 0, sizeBytes: buf.byteLength });
    CAD_BINARY_CACHE.set(filePath, buf);
    return buf;
  };

  const loadPromise = fetchPayload();
  if (!isRemoteOrBlob) {
    IN_FLIGHT_CAD_LOADS.set(filePath, loadPromise);
  }
  try {
    return await loadPromise;
  } finally {
    if (!isRemoteOrBlob) {
      IN_FLIGHT_CAD_LOADS.delete(filePath);
    }
  }
}

/**
 * Resolves and parses a .step / .stp / .stl / .obj / .glb / .gltf file into a Three.js Object3D tree.
 * Reuses mtime-validated parsed geometry templates across tab/screen switches for <3ms instant reopen.
 */
export async function loadCadAssetTree(
  modelUrl: string,
  onStatus?: (msg: string) => void,
  fileNameHint?: string
): Promise<THREE.Object3D> {
  let effectivePath = modelUrl;
  const checkName = (fileNameHint || effectivePath).toLowerCase();

  if (checkName.endsWith('.step') || checkName.endsWith('.stp')) {
    onStatus?.('Tessellating STEP BREP via OpenCASCADE...');
    const conv = await convertStepToViewerAsset(effectivePath);
    if (!conv.ok || !conv.assetPath) {
      throw new Error(conv.error || 'Failed converting STEP file to 3D mesh');
    }
    effectivePath = conv.assetPath;
  }

  const isRemoteOrBlob = /^(?:blob:|https?:|data:|asset:)/i.test(effectivePath);
  const lowerPre = (fileNameHint && !effectivePath.includes('.') ? fileNameHint : effectivePath).toLowerCase();
  const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);

  // Native Rust STL geometry fast-path: parses STL & computes face normals off the JS main thread,
  // returning 24-byte aligned zero-copy Float32Array buffers (or 17-byte UNCHANGED cache hit).
  // If backend falls back to status=1 raw envelope or legacy bytes, reuse them without a second IPC read.
  let prefetchedBuffer: ArrayBuffer | null = null;
  if (!isRemoteOrBlob && hasTauri && lowerPre.endsWith('.stl')) {
    const cachedBuf = CAD_BINARY_CACHE.get(effectivePath);
    const cachedMeta = CAD_BINARY_META.get(effectivePath);
    const cachedSceneKey = cachedMeta
      ? `${effectivePath}::${cachedMeta.mtimeMs}::${cachedMeta.sizeBytes}`
      : null;
    try {
      const raw = await invoke<ArrayBuffer>('mcad_read_cad_asset', {
        path: effectivePath,
        envelope: true,
        stlBuffers: true,
        ifModifiedSinceMs: cachedMeta && cachedMeta.mtimeMs > 0 ? cachedMeta.mtimeMs : undefined,
        ifSizeBytes: cachedMeta ? cachedMeta.sizeBytes : undefined,
      });
      if (raw && raw.byteLength > 0) {
        const parsedEnv = parseCadEnvelopeResponse(raw);
        if (parsedEnv.isEnvelope && parsedEnv.unchanged) {
          if (cachedSceneKey) {
            const cachedClone = PARSED_SCENE_CACHE.getClone(cachedSceneKey);
            if (cachedClone) return cachedClone;
          }
          if (cachedBuf) {
            prefetchedBuffer = cachedBuf;
          }
        } else if (parsedEnv.isEnvelope && parsedEnv.stlBuffers) {
          if (
            cachedMeta &&
            (cachedMeta.mtimeMs !== parsedEnv.mtimeMs || cachedMeta.sizeBytes !== parsedEnv.sizeBytes)
          ) {
            PARSED_SCENE_CACHE.deleteByPath(effectivePath);
          }
          CAD_BINARY_META.set(effectivePath, {
            mtimeMs: parsedEnv.mtimeMs,
            sizeBytes: parsedEnv.sizeBytes,
          });
          const geo = buildStlBufferGeometryFromRustBuffers(
            parsedEnv.stlBuffers.positions,
            parsedEnv.stlBuffers.normals
          );
          const mat = new THREE.MeshStandardMaterial({
            color: 0x64748b,
            roughness: 0.38,
            metalness: 0.25,
          });
          const rawName =
            (fileNameHint || modelUrl).split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'STL_Body';
          const mesh = new THREE.Mesh(geo, mat);
          mesh.name = rawName;
          const group = new THREE.Group();
          group.add(mesh);
          const key = `${effectivePath}::${parsedEnv.mtimeMs}::${parsedEnv.sizeBytes}`;
          return PARSED_SCENE_CACHE.putAndClone(key, group);
        } else if (parsedEnv.isEnvelope) {
          // status=1 raw STL payload: cache and reuse without issuing a second IPC round-trip
          if (
            cachedMeta &&
            (cachedMeta.mtimeMs !== parsedEnv.mtimeMs || cachedMeta.sizeBytes !== parsedEnv.sizeBytes)
          ) {
            PARSED_SCENE_CACHE.deleteByPath(effectivePath);
          }
          CAD_BINARY_META.set(effectivePath, {
            mtimeMs: parsedEnv.mtimeMs,
            sizeBytes: parsedEnv.sizeBytes,
          });
          CAD_BINARY_CACHE.set(effectivePath, parsedEnv.payload);
          prefetchedBuffer = parsedEnv.payload;
        } else {
          // Legacy raw byte stream from pre-envelope backend
          CAD_BINARY_META.set(effectivePath, { mtimeMs: 0, sizeBytes: raw.byteLength });
          CAD_BINARY_CACHE.set(effectivePath, raw);
          prefetchedBuffer = raw;
        }
      }
    } catch {}
  }

  const buffer = prefetchedBuffer ?? (await readCadBinaryPayload(effectivePath));
  const meta = CAD_BINARY_META.get(effectivePath);
  const sceneCacheKey = !isRemoteOrBlob
    ? `${effectivePath}::${meta?.mtimeMs ?? 0}::${meta?.sizeBytes ?? buffer.byteLength}`
    : null;

  if (sceneCacheKey) {
    const cachedClone = PARSED_SCENE_CACHE.getClone(sceneCacheKey);
    if (cachedClone) {
      return cachedClone;
    }
  }

  const lower = (fileNameHint && !effectivePath.includes('.') ? fileNameHint : effectivePath).toLowerCase();
  let parsedRoot: THREE.Object3D;

  if (lower.endsWith('.stl')) {
    const stlLoader = new STLLoader();
    const geo = stlLoader.parse(buffer);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.38,
      metalness: 0.25,
    });
    const rawName = (fileNameHint || modelUrl).split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'STL_Body';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = rawName;
    const group = new THREE.Group();
    group.add(mesh);
    parsedRoot = group;
  } else if (lower.endsWith('.obj')) {
    const text = new TextDecoder('utf-8').decode(buffer);
    const objLoader = new OBJLoader();
    const objGroup = objLoader.parse(text);
    const fallbackMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.4,
      metalness: 0.22,
    });
    objGroup.traverse((child: any) => {
      if (child.isMesh) {
        if (!child.geometry.attributes?.normal) {
          child.geometry.computeVertexNormals();
        }
        if (!child.material) {
          child.material = fallbackMat.clone();
        }
      }
    });
    parsedRoot = objGroup;
  } else {
    const gltfLoader = new GLTFLoader();
    const gltf = await new Promise<any>((resolve, reject) => {
      gltfLoader.parse(buffer, '', resolve, reject);
    });
    parsedRoot = gltf.scene;
  }

  if (sceneCacheKey) {
    PARSED_SCENE_CACHE.set(sceneCacheKey, effectivePath, parsedRoot);
    return cloneParsedCadTemplate(parsedRoot);
  }
  return parsedRoot;
}

export function computeCadCameraPoseFromVector(
  direction: THREE.Vector3,
  box?: THREE.Box3
): { pos: THREE.Vector3; center: THREE.Vector3 } {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3(100, 24.2, 60);
  if (box && !box.isEmpty()) {
    box.getCenter(center);
    box.getSize(size);
  }
  const maxDim = Math.max(size.x, size.y, size.z, 10);
  const fovRad = 42 * (Math.PI / 180);
  const radius = Math.max(((maxDim / 2) / Math.tan(fovRad / 2)) * 1.5, 30);

  const dir = direction.clone();
  if (dir.lengthSq() < 1e-8) dir.set(0.65, 0.72, 0.65);
  dir.normalize();

  if (Math.abs(dir.x) < 1e-4 && Math.abs(dir.z) < 1e-4 && Math.abs(dir.y) > 0.99) {
    dir.z = 0.002;
    dir.normalize();
  }

  const pos = center.clone().addScaledVector(dir, radius);
  return { pos, center };
}

export function computeCadCameraPose(
  preset: CameraPreset,
  box?: THREE.Box3
): { pos: THREE.Vector3; center: THREE.Vector3 } {
  const dir = new THREE.Vector3();
  switch (preset) {
    case 'iso':
      dir.set(0.65, 0.72, 0.65);
      break;
    case 'top':
      dir.set(0, 1, 0.002);
      break;
    case 'bottom':
      dir.set(0, -1, 0.002);
      break;
    case 'front':
      dir.set(0, 0, 1);
      break;
    case 'back':
      dir.set(0, 0, -1);
      break;
    case 'left':
      dir.set(-1, 0, 0);
      break;
    case 'right':
      dir.set(1, 0, 0);
      break;
  }
  return computeCadCameraPoseFromVector(dir, box);
}

function closestPointOnSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 {
  const ab = new THREE.Vector3().subVectors(b, a);
  const ap = new THREE.Vector3().subVectors(p, a);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-10) return a.clone();
  const t = Math.max(0, Math.min(1, ap.dot(ab) / lenSq));
  return new THREE.Vector3().copy(a).addScaledVector(ab, t);
}

/**
 * Zoom- and distance-aware CAD feature snapping:
 * 1. Triangle vertex corner
 * 2. Triangle edge midpoint
 * 3. Triangle edge projection
 * 4. Exact ray surface intersection
 */
export function findSnapVertexOrPoint(
  hit: THREE.Intersection,
  stats: McadModelStats,
  camera?: THREE.Camera,
  viewportHeightPx: number = 720
): { point: THREE.Vector3; snapType: SnapFeatureType } {
  const pt = hit.point.clone();
  const mesh = hit.object as THREE.Mesh;
  const posAttr = mesh?.geometry?.attributes?.position;
  if (!posAttr || !hit.face) return { point: pt, snapType: 'surface' };

  let worldPerPx = stats.assemblySize.length() * 0.0012;
  if (camera) {
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const pCam = camera as THREE.PerspectiveCamera;
      const dist = Math.max(pCam.position.distanceTo(pt), 1);
      const visH = 2 * dist * Math.tan((pCam.fov * Math.PI) / 360);
      worldPerPx = visH / Math.max(viewportHeightPx, 240);
    } else if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const oCam = camera as THREE.OrthographicCamera;
      const visH = Math.abs(oCam.top - oCam.bottom) / Math.max(oCam.zoom, 0.01);
      worldPerPx = visH / Math.max(viewportHeightPx, 240);
    }
  }

  const maxSensible = Math.max(stats.assemblySize.length() * 0.04, 2.5);
  const snapThresh = Math.min(Math.max(worldPerPx * 12, 0.25), maxSensible);

  const vA = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.a).applyMatrix4(mesh.matrixWorld);
  const vB = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.b).applyMatrix4(mesh.matrixWorld);
  const vC = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.c).applyMatrix4(mesh.matrixWorld);

  let bestVertexDist = snapThresh;
  let snappedVertex: THREE.Vector3 | null = null;
  for (const v of [vA, vB, vC]) {
    const d = v.distanceTo(pt);
    if (d < bestVertexDist) {
      bestVertexDist = d;
      snappedVertex = v.clone();
    }
  }
  if (snappedVertex) return { point: snappedVertex, snapType: 'vertex' };

  const midThresh = snapThresh * 0.85;
  let bestMidDist = midThresh;
  let snappedMid: THREE.Vector3 | null = null;
  const edgePairs: [THREE.Vector3, THREE.Vector3][] = [
    [vA, vB],
    [vB, vC],
    [vC, vA],
  ];
  for (const [p1, p2] of edgePairs) {
    const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
    const d = mid.distanceTo(pt);
    if (d < bestMidDist) {
      bestMidDist = d;
      snappedMid = mid;
    }
  }
  if (snappedMid) return { point: snappedMid, snapType: 'midpoint' };

  const edgeThresh = snapThresh * 0.72;
  let bestEdgeDist = edgeThresh;
  let snappedEdge: THREE.Vector3 | null = null;
  for (const [p1, p2] of edgePairs) {
    const proj = closestPointOnSegment(pt, p1, p2);
    const d = proj.distanceTo(pt);
    if (d < bestEdgeDist) {
      bestEdgeDist = d;
      snappedEdge = proj;
    }
  }
  if (snappedEdge) return { point: snappedEdge, snapType: 'edge' };

  return { point: pt, snapType: 'surface' };
}
