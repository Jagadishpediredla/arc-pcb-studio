/**
 * MCAD 3D Viewer Performance Cache & Agent Visual Critique Harness.
 * Provides byte-budgeted LRU binary caching, deterministic multi-angle/cutaway/exploded
 * camera pose framing, adaptive DPR throttling, and low-token agent capture batching.
 */

export type McadHarnessPresetId =
  | 'iso_front'
  | 'iso_rear'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'pcb_split_cutaway'
  | 'exploded_audit';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface McadHarnessPreset {
  id: McadHarnessPresetId;
  label: string;
  direction: Vec3Tuple;
  up: Vec3Tuple;
  fillRatio: number;
  sectionPlane: { axis: 'x' | 'y' | 'z'; normalizedOffset: number } | null;
  explodeFactor: number;
  purpose: string;
}

export interface FramedCameraPose {
  presetId: McadHarnessPresetId;
  position: Vec3Tuple;
  target: Vec3Tuple;
  up: Vec3Tuple;
  distance: number;
  sectionPlane: { axis: 'x' | 'y' | 'z'; worldOffset: number } | null;
  explodeFactor: number;
}

export const MCAD_VISUAL_HARNESS_PRESETS: Record<McadHarnessPresetId, McadHarnessPreset> = {
  iso_front: {
    id: 'iso_front',
    label: 'Isometric Front',
    direction: { x: 1, y: 0.82, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.76,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Overall enclosure proportions, front/right port cutouts, exterior fillets.',
  },
  iso_rear: {
    id: 'iso_rear',
    label: 'Isometric Rear',
    direction: { x: -1, y: 0.82, z: -1 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.76,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Rear/left connector cutouts, cable glands, and rear vents.',
  },
  front: {
    id: 'front',
    label: 'Front Elevation',
    direction: { x: 0, y: 0, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Check South-edge connector Z-alignment and horizontal seam.',
  },
  back: {
    id: 'back',
    label: 'Rear Elevation',
    direction: { x: 0, y: 0, z: -1 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Check North-edge connector cutouts and rear seam.',
  },
  left: {
    id: 'left',
    label: 'Left Elevation',
    direction: { x: -1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Check West-edge USB/power cutouts and wall profile.',
  },
  right: {
    id: 'right',
    label: 'Right Elevation',
    direction: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Check East-edge port cutouts and button/LED openings.',
  },
  top: {
    id: 'top',
    label: 'Top Plan',
    direction: { x: 0, y: 1, z: 0.001 },
    up: { x: 0, y: 0, z: -1 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Verify top display/button/LED openings, vents, and outer corner radii.',
  },
  bottom: {
    id: 'bottom',
    label: 'Bottom Plan',
    direction: { x: 0, y: -1, z: 0.001 },
    up: { x: 0, y: 0, z: 1 },
    fillRatio: 0.78,
    sectionPlane: null,
    explodeFactor: 0,
    purpose: 'Verify counterbored screw holes, rubber foot pockets, and bottom vents.',
  },
  pcb_split_cutaway: {
    id: 'pcb_split_cutaway',
    label: 'PCB Split Cutaway',
    direction: { x: 0.85, y: 0.55, z: 0.85 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.76,
    sectionPlane: { axis: 'z', normalizedOffset: 0.5 },
    explodeFactor: 0,
    purpose: 'Inspect internal wall thickness, PCB standoff seating, lip-and-groove interlock, and Z-clearance.',
  },
  exploded_audit: {
    id: 'exploded_audit',
    label: 'Exploded Assembly Audit',
    direction: { x: 1, y: 0.78, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    fillRatio: 0.7,
    sectionPlane: null,
    explodeFactor: 0.65,
    purpose: 'Verify multi-part separation between base, PCB, and lid with aligned screw bosses.',
  },
};

export function computeFramedCameraPose(
  presetId: McadHarnessPresetId,
  boundsCenter: Vec3Tuple,
  boundsSize: Vec3Tuple,
  fovDeg: number = 40
): FramedCameraPose {
  const preset = MCAD_VISUAL_HARNESS_PRESETS[presetId];
  const len = Math.hypot(preset.direction.x, preset.direction.y, preset.direction.z) || 1;
  const dx = preset.direction.x / len;
  const dy = preset.direction.y / len;
  const dz = preset.direction.z / len;

  const radius = Math.max(
    1,
    0.5 * Math.hypot(boundsSize.x || 1, boundsSize.y || 1, boundsSize.z || 1)
  );
  const halfFovRad = (Math.max(15, Math.min(90, fovDeg)) * Math.PI) / 360;
  const explodeBoost = 1 + preset.explodeFactor * 0.45;
  const distance = Number(((radius / Math.sin(halfFovRad)) * (1 / preset.fillRatio) * explodeBoost).toFixed(3));

  const sectionPlane = preset.sectionPlane
    ? {
        axis: preset.sectionPlane.axis,
        worldOffset: Number(
          (
            boundsCenter[preset.sectionPlane.axis] +
            (preset.sectionPlane.normalizedOffset - 0.5) * boundsSize[preset.sectionPlane.axis]
          ).toFixed(3)
        ),
      }
    : null;

  return {
    presetId,
    position: {
      x: Number((boundsCenter.x + dx * distance).toFixed(3)),
      y: Number((boundsCenter.y + dy * distance).toFixed(3)),
      z: Number((boundsCenter.z + dz * distance).toFixed(3)),
    },
    target: { ...boundsCenter },
    up: { ...preset.up },
    distance,
    sectionPlane,
    explodeFactor: preset.explodeFactor,
  };
}

export interface AdaptiveDprInput {
  isInteracting: boolean;
  isSoftwareGl: boolean;
  devicePixelRatio: number;
  triangleCount: number;
}

export function computeAdaptiveDpr(input: AdaptiveDprInput): number {
  const rawDpr = Math.max(1, Math.min(3, input.devicePixelRatio || 1));
  if (input.isSoftwareGl) {
    return input.isInteracting ? 0.75 : 1.0;
  }
  const isHeavyMesh = input.triangleCount > 150_000;
  if (input.isInteracting) {
    return Number(Math.min(rawDpr, isHeavyMesh ? 1.0 : 1.35).toFixed(2));
  }
  return Number(Math.min(rawDpr, isHeavyMesh ? 1.5 : 2.0).toFixed(2));
}

export function planVisualCritiqueCaptureBatch(opts: {
  hasPcbAssembly: boolean;
  hasMultiPartAssembly: boolean;
}): McadHarnessPresetId[] {
  const plan: McadHarnessPresetId[] = ['iso_front', 'iso_rear', 'pcb_split_cutaway'];
  if (opts.hasPcbAssembly) {
    plan.push('top');
  }
  if (opts.hasMultiPartAssembly) {
    plan.push('exploded_audit');
  }
  return plan;
}

/**
 * Byte-budgeted LRU cache for binary CAD assets (.glb / .stl / .obj)
 * preventing unbounded RAM growth across repeated builds and tab switches.
 */
export class CadAssetByteLruCache {
  private readonly store = new Map<string, ArrayBuffer>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number = 12,
    private readonly maxBytes: number = 48 * 1024 * 1024
  ) {}

  get(key: string): ArrayBuffer | undefined {
    const existing = this.store.get(key);
    if (!existing) return undefined;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, existing);
    return existing;
  }

  set(key: string, value: ArrayBuffer): void {
    const byteLen = value.byteLength;
    if (byteLen > this.maxBytes) return;
    const prev = this.store.get(key);
    if (prev) {
      this.totalBytes -= prev.byteLength;
      this.store.delete(key);
    }
    while (
      this.store.size >= this.maxEntries ||
      (this.totalBytes + byteLen > this.maxBytes && this.store.size > 0)
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestBuf = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldestBuf) this.totalBytes -= oldestBuf.byteLength;
    }
    this.store.set(key, value);
    this.totalBytes += byteLen;
  }

  delete(key: string): void {
    const prev = this.store.get(key);
    if (prev) {
      this.totalBytes -= prev.byteLength;
      this.store.delete(key);
    }
  }

  clear(): void {
    this.store.clear();
    this.totalBytes = 0;
  }

  stats(): { entries: number; totalBytes: number; maxEntries: number; maxBytes: number } {
    return {
      entries: this.store.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }
}
