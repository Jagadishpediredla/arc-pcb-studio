/**
 * ecadCameraBridge.ts — Programmatic ECAD 3D/2D/Schematic Camera, Angle & Part Resolver Bridge
 *
 * Keeps math, part-number/value/footprint lookup, and viewer controller registration modular
 * so Pico agent (`ecad_visualize` + `snip_ui`) and `uiNavPointer` (`zoom`) can:
 *   - Open direct .glb/.gltf models or KiCad .kicad_pro/.kicad_sch/.kicad_pcb files
 *   - Find and tightly zoom to parts by reference designator OR part number / value / lib_id
 *   - Orbit/position the 3D PCB camera to arbitrary spherical angles, axis vectors, or presets
 *   - Snap and flush offscreen renders silently in background tabs with zero UI disturbance
 */

import type { EcadActiveTab, EcadNetlistData, EcadProjectInfo } from '../../stores/ecadStore';

export type EcadCameraPreset =
  | 'iso'
  | 'iso_ne'
  | 'iso_nw'
  | 'iso_se'
  | 'iso_sw'
  | 'top'
  | 'bottom'
  | 'bottom_iso'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'edge_on';

export type CameraAxisName = '+x' | '-x' | '+y' | '-y' | '+z' | '-z' | 'x' | 'y' | 'z';

export interface EcadCameraCommand {
  ref?: string | null;
  net?: string | null;
  preset?: EcadCameraPreset | string;
  azimuth_deg?: number;
  elevation_deg?: number;
  delta_azimuth_deg?: number;
  delta_elevation_deg?: number;
  axis?: CameraAxisName | [number, number, number];
  camera_position?: [number, number, number];
  target_position?: [number, number, number];
  up?: [number, number, number];
  zoom?: number;
  distance?: number;
  surroundings?: number;
  bounds_mm?: [number, number, number, number];
  paper_mm?: [number, number];
  fit?: boolean;
  flip?: boolean;
  rotate_deg?: number;
  dim_others?: boolean;
  spotlight?: boolean;
  animate?: boolean;
  compare_mode?: '3d_pcb' | 'pcb_layers' | 'off';
  left_layer?: string;
  right_layer?: string;
  position_mm?: [number, number];
  offset_mm?: number;
  pan_mm?: [number, number];
  show_parts?: boolean;
}

export interface EcadCameraTelemetry {
  tab: EcadActiveTab;
  azimuth_deg?: number;
  elevation_deg?: number;
  view_axis?: [number, number, number];
  camera_pos?: [number, number, number];
  target_pos?: [number, number, number];
  distance?: number;
  zoom?: number;
  preset?: string;
  cx?: number;
  cy?: number;
  zoom_pct?: number;
  flipped?: boolean;
  rotation_deg?: number;
  focused_ref?: string | null;
  compare_mode?: '3d_pcb' | 'pcb_layers' | null;
  left_pane?: string;
  right_pane?: string;
  position_mm?: [number, number] | null;
}

export interface EcadViewerController {
  isReady: (requiredLayers?: string[]) => boolean;
  applyCamera: (cmd: EcadCameraCommand) => Promise<EcadCameraTelemetry> | EcadCameraTelemetry;
  getTelemetry: () => EcadCameraTelemetry;
  flushRender?: () => void;
}

export interface EcadPartMatch {
  ref: string;
  value: string;
  footprint: string;
  lib_id: string;
  side: 'top' | 'bottom' | 'unknown';
  sheet_index: number | null;
  sheet_name: string | null;
  xy_mm: [number, number] | null;
  match_reason: 'ref_exact' | 'ref_partial' | 'part_exact' | 'part_substring';
}

const REGISTRY_KEY = '__arcEcadViewerControllers__';

function getRegistry(): Map<EcadActiveTab, EcadViewerController> {
  const host = (typeof window !== 'undefined' ? window : globalThis) as any;
  if (!host[REGISTRY_KEY]) {
    host[REGISTRY_KEY] = new Map<EcadActiveTab, EcadViewerController>();
  }
  return host[REGISTRY_KEY];
}

export function registerEcadViewerController(
  tab: EcadActiveTab,
  controller: EcadViewerController | null
): void {
  const reg = getRegistry();
  if (!controller) reg.delete(tab);
  else reg.set(tab, controller);
}

export function getEcadViewerController(tab: EcadActiveTab): EcadViewerController | null {
  return getRegistry().get(tab) || null;
}

export function getRegisteredEcadTabForElement(
  el: HTMLElement | null,
  targetHint?: string
): EcadActiveTab | null {
  const tabWrap = el?.closest?.('[data-ecad-tab]')?.getAttribute('data-ecad-tab');
  if (tabWrap === 'pcb_3d' || tabWrap === 'pcb_2d' || tabWrap === 'schematic') {
    return getEcadViewerController(tabWrap) ? tabWrap : null;
  }
  const clean = (targetHint || '').toLowerCase();
  if (clean === 'pcb_3d' || clean === '3d') return getEcadViewerController('pcb_3d') ? 'pcb_3d' : null;
  if (clean === 'pcb_2d' || clean === '2d' || clean === 'pcb') return getEcadViewerController('pcb_2d') ? 'pcb_2d' : null;
  if (clean === 'schematic' || clean === 'sch') return getEcadViewerController('schematic') ? 'schematic' : null;
  return null;
}

export const CAMERA_PRESET_ANGLES: Record<
  EcadCameraPreset,
  { azimuth_deg: number; elevation_deg: number }
> = {
  iso: { azimuth_deg: 45, elevation_deg: 50 },
  iso_ne: { azimuth_deg: 45, elevation_deg: 50 },
  iso_nw: { azimuth_deg: 135, elevation_deg: 50 },
  iso_sw: { azimuth_deg: -135, elevation_deg: 50 },
  iso_se: { azimuth_deg: -45, elevation_deg: 50 },
  top: { azimuth_deg: 90, elevation_deg: 89.85 },
  bottom: { azimuth_deg: 90, elevation_deg: -89.85 },
  bottom_iso: { azimuth_deg: 45, elevation_deg: -50 },
  front: { azimuth_deg: 90, elevation_deg: 8 },
  back: { azimuth_deg: -90, elevation_deg: 8 },
  left: { azimuth_deg: 180, elevation_deg: 8 },
  right: { azimuth_deg: 0, elevation_deg: 8 },
  edge_on: { azimuth_deg: 45, elevation_deg: 5 },
};

export function normalizeVec3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-8) return [0.62, 0.76, 0.2];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function roundTuple3(v: [number, number, number], digits = 4): [number, number, number] {
  const m = Math.pow(10, digits);
  return [
    Math.round(v[0] * m) / m,
    Math.round(v[1] * m) / m,
    Math.round(v[2] * m) / m,
  ];
}

export function axisSpecToVector(axis?: CameraAxisName | [number, number, number]): [number, number, number] | null {
  if (!axis) return null;
  if (Array.isArray(axis) && axis.length === 3) {
    return normalizeVec3([Number(axis[0]) || 0, Number(axis[1]) || 0, Number(axis[2]) || 0]);
  }
  const s = String(axis).trim().toLowerCase();
  switch (s) {
    case '+x':
    case 'x':
      return [1, 0.05, 0];
    case '-x':
      return [-1, 0.05, 0];
    case '+y':
    case 'y':
      return [0, 1, 0.002];
    case '-y':
      return [0, -1, 0.002];
    case '+z':
    case 'z':
      return [0, 0.05, 1];
    case '-z':
      return [0, 0.05, -1];
    default:
      return null;
  }
}

export function sphericalToDirection(azimuthDeg: number, elevationDeg: number): [number, number, number] {
  const clampedEl = Math.max(-89.9, Math.min(89.9, elevationDeg));
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (clampedEl * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return normalizeVec3([cosEl * Math.cos(az), Math.sin(el), cosEl * Math.sin(az)]);
}

export function directionToAngles(dir: [number, number, number]): { azimuth_deg: number; elevation_deg: number } {
  const [x, y, z] = normalizeVec3(dir);
  const el = Math.asin(Math.max(-1, Math.min(1, y))) * (180 / Math.PI);
  const az = Math.atan2(z, x) * (180 / Math.PI);
  return {
    azimuth_deg: Math.round(az * 10) / 10,
    elevation_deg: Math.round(el * 10) / 10,
  };
}

export function computeTightFocusDistance(
  boxSize: [number, number, number],
  fovDeg = 45,
  zoomMultiplier = 1,
  boardRadius = 0.05,
  surroundings = 1
): number {
  const maxDim = Math.max(boxSize[0], boxSize[1], boxSize[2], 0.0012);
  const halfFovRad = ((fovDeg * 0.5) * Math.PI) / 180;
  const sinHalf = Math.max(0.1, Math.sin(halfFovRad));
  const surr = Math.max(0.45, Math.min(4, Number(surroundings) || 1));
  // Frame component + surroundings clearly, further scaled by user zoom multiplier
  const baseDist = ((maxDim * 0.78) / sinHalf) * surr;
  const z = Math.max(0.15, Math.min(12, Number(zoomMultiplier) || 1));
  return Math.min(Math.max(boardRadius * 3.5, 0.08), Math.max(0.0035, baseDist / z));
}

export interface ComputedCameraPose {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  azimuth_deg: number;
  elevation_deg: number;
  view_axis: [number, number, number];
  distance: number;
}

export function computeCameraPoseFromCommand(params: {
  cmd: EcadCameraCommand;
  currentTarget: [number, number, number];
  currentPosition: [number, number, number];
  boardCenter: [number, number, number];
  boardRadius: number;
  partBoxCenter?: [number, number, number];
  partBoxSize?: [number, number, number];
  partSide?: 'top' | 'bottom';
  fovDeg?: number;
}): ComputedCameraPose {
  const { cmd, currentTarget, currentPosition, boardCenter, boardRadius, partBoxCenter, partBoxSize, partSide, fovDeg = 45 } = params;

  const target: [number, number, number] = cmd.target_position
    ? [cmd.target_position[0], cmd.target_position[1], cmd.target_position[2]]
    : partBoxCenter
      ? [...partBoxCenter]
      : cmd.fit || cmd.preset
        ? [...boardCenter]
        : [...currentTarget];

  const curOffset: [number, number, number] = [
    currentPosition[0] - currentTarget[0],
    currentPosition[1] - currentTarget[1],
    currentPosition[2] - currentTarget[2],
  ];
  const curDist = Math.max(1e-4, Math.hypot(curOffset[0], curOffset[1], curOffset[2]));
  const curAngles = directionToAngles(curOffset);

  if (cmd.camera_position) {
    const pos: [number, number, number] = [...cmd.camera_position];
    const diff: [number, number, number] = [pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]];
    const dist = Math.max(1e-4, Math.hypot(diff[0], diff[1], diff[2]));
    const dir = normalizeVec3(diff);
    const angles = directionToAngles(dir);
    return {
      position: pos,
      target,
      up: cmd.up ? normalizeVec3(cmd.up) : [0, 1, 0],
      azimuth_deg: angles.azimuth_deg,
      elevation_deg: angles.elevation_deg,
      view_axis: roundTuple3(dir),
      distance: Math.round(dist * 10000) / 10000,
    };
  }

  let viewDir: [number, number, number];
  const presetKey = cmd.preset ? String(cmd.preset).toLowerCase() as EcadCameraPreset : undefined;
  const presetAngles = presetKey && presetKey in CAMERA_PRESET_ANGLES ? CAMERA_PRESET_ANGLES[presetKey] : undefined;
  const axisVec = axisSpecToVector(cmd.axis);

  if (axisVec) {
    viewDir = axisVec;
  } else if (typeof cmd.azimuth_deg === 'number' || typeof cmd.elevation_deg === 'number') {
    const az = typeof cmd.azimuth_deg === 'number' ? cmd.azimuth_deg : curAngles.azimuth_deg;
    const el = typeof cmd.elevation_deg === 'number' ? cmd.elevation_deg : curAngles.elevation_deg;
    viewDir = sphericalToDirection(az, el);
  } else if (typeof cmd.delta_azimuth_deg === 'number' || typeof cmd.delta_elevation_deg === 'number') {
    const az = curAngles.azimuth_deg + (cmd.delta_azimuth_deg || 0);
    const el = curAngles.elevation_deg + (cmd.delta_elevation_deg || 0);
    viewDir = sphericalToDirection(az, el);
  } else if (presetAngles) {
    viewDir = sphericalToDirection(presetAngles.azimuth_deg, presetAngles.elevation_deg);
  } else {
    viewDir = normalizeVec3(curOffset);
    if (partSide === 'bottom' && viewDir[1] >= 0) {
      viewDir = normalizeVec3([viewDir[0], -Math.max(Math.abs(viewDir[1]), 0.35), viewDir[2]]);
    } else if (partSide === 'top' && viewDir[1] < 0) {
      viewDir = normalizeVec3([viewDir[0], Math.max(Math.abs(viewDir[1]), 0.35), viewDir[2]]);
    }
  }

  const defaultBoardDist = Math.max(boardRadius * 2.25, 0.05);
  let dist = curDist;

  if (typeof cmd.distance === 'number' && cmd.distance > 0) {
    dist = cmd.distance;
  } else if (partBoxSize) {
    dist = computeTightFocusDistance(partBoxSize, fovDeg, cmd.zoom ?? 1, boardRadius, cmd.surroundings ?? 1);
  } else if (cmd.fit || presetAngles || axisVec) {
    dist = defaultBoardDist / Math.max(0.2, Math.min(8, Number(cmd.zoom) || 1));
  } else if (typeof cmd.zoom === 'number' && cmd.zoom > 0) {
    dist = Math.max(0.0025, curDist / cmd.zoom);
  }

  const position: [number, number, number] = [
    target[0] + viewDir[0] * dist,
    target[1] + viewDir[1] * dist,
    target[2] + viewDir[2] * dist,
  ];
  const angles = directionToAngles(viewDir);

  return {
    position,
    target,
    up: cmd.up ? normalizeVec3(cmd.up) : [0, 1, 0],
    azimuth_deg: angles.azimuth_deg,
    elevation_deg: angles.elevation_deg,
    view_axis: roundTuple3(viewDir),
    distance: Math.round(dist * 10000) / 10000,
  };
}

const CATEGORY_KEYWORD_MATCH: Record<string, { refPrefix: RegExp; metaPattern: RegExp }> = {
  capacitor: { refPrefix: /^C\d+/i, metaPattern: /capacitor|cap_|\bc_\d/i },
  capacitors: { refPrefix: /^C\d+/i, metaPattern: /capacitor|cap_|\bc_\d/i },
  resistor: { refPrefix: /^R\d+/i, metaPattern: /resistor|res_|\br_\d/i },
  resistors: { refPrefix: /^R\d+/i, metaPattern: /resistor|res_|\br_\d/i },
  inductor: { refPrefix: /^L\d+/i, metaPattern: /inductor|choke|ferrite/i },
  inductors: { refPrefix: /^L\d+/i, metaPattern: /inductor|choke|ferrite/i },
  diode: { refPrefix: /^D\d+/i, metaPattern: /diode|led|tvs|schottky|zener/i },
  diodes: { refPrefix: /^D\d+/i, metaPattern: /diode|led|tvs|schottky|zener/i },
  led: { refPrefix: /^(D|LED)\d+/i, metaPattern: /\bled\b/i },
  transistor: { refPrefix: /^Q\d+/i, metaPattern: /mosfet|transistor|bjt|jfet|sot-23/i },
  connector: { refPrefix: /^J\d+/i, metaPattern: /connector|usb|header|jst|jack|pinheader/i },
  connectors: { refPrefix: /^J\d+/i, metaPattern: /connector|usb|header|jst|jack|pinheader/i },
  crystal: { refPrefix: /^[XY]\d+/i, metaPattern: /crystal|oscillator|xtal/i },
  ic: { refPrefix: /^U\d+/i, metaPattern: /mcu|regulator|ic|qfn|lqfp|soic|tssop|bga/i },
};

/**
 * Resolves a component by explicit Ref (e.g. U1, C5), Part Number / Value / Footprint / Lib ID,
 * category keyword (e.g. "capacitor", "resistor"), or PCB side filter (`top` / `bottom`).
 */
export function resolveEcadPartMatches(
  params: { ref?: string | null; part?: string | null; side?: 'top' | 'bottom' | 'all' },
  project: EcadProjectInfo | null | undefined,
  netlist: EcadNetlistData | null | undefined
): EcadPartMatch[] {
  const refQ = (params.ref || '').trim().toUpperCase();
  const partQ = (params.part || '').trim().toLowerCase();
  const sideFilter = params.side && params.side !== 'all' ? params.side : undefined;
  const query = refQ || partQ;
  if (!query && !sideFilter) return [];

  const fps = project?.pcb_footprints || [];
  const syms = project?.sch_symbols || [];
  const netComps = netlist?.components || [];

  const byRef = new Map<string, Omit<EcadPartMatch, 'match_reason'>>();
  const ensureEntry = (rawRef: string) => {
    const u = rawRef.trim().toUpperCase();
    let e = byRef.get(u);
    if (!e) {
      e = {
        ref: rawRef.trim(),
        value: '',
        footprint: '',
        lib_id: '',
        side: 'unknown',
        sheet_index: null,
        sheet_name: null,
        xy_mm: null,
      };
      byRef.set(u, e);
    }
    return e;
  };

  for (const nc of netComps) {
    if (!nc.reference) continue;
    const e = ensureEntry(nc.reference);
    if (nc.value) e.value = nc.value;
    if (nc.footprint) e.footprint = nc.footprint;
  }
  for (const sym of syms) {
    if (!sym.reference) continue;
    const e = ensureEntry(sym.reference);
    if (!e.value && sym.value) e.value = sym.value;
    if (!e.lib_id && sym.lib_id) e.lib_id = sym.lib_id;
    if (e.sheet_index === null) e.sheet_index = sym.sheet_index;
    if (!e.sheet_name) e.sheet_name = sym.sheet_name;
    if (!e.xy_mm) e.xy_mm = [sym.x, sym.y];
  }
  for (const fp of fps) {
    if (!fp.reference) continue;
    const e = ensureEntry(fp.reference);
    if (!e.value && fp.value) e.value = fp.value;
    if (!e.footprint && (fp as any).footprint) e.footprint = (fp as any).footprint;
    e.side = fp.side === 'bottom' || fp.layer?.startsWith('B.') ? 'bottom' : 'top';
    e.xy_mm = [fp.x, fp.y];
  }

  const categoryMatcher = partQ ? CATEGORY_KEYWORD_MATCH[partQ] : undefined;
  const out: EcadPartMatch[] = [];

  for (const [uRef, meta] of byRef.entries()) {
    if (sideFilter && meta.side !== 'unknown' && meta.side !== sideFilter) {
      continue;
    }
    if (!query && sideFilter) {
      if (meta.side === sideFilter) {
        out.push({ ...meta, match_reason: 'part_substring' });
      }
      continue;
    }
    if (refQ) {
      if (uRef === refQ) {
        out.push({ ...meta, match_reason: 'ref_exact' });
        continue;
      }
      if (!partQ && uRef.includes(refQ)) {
        out.push({ ...meta, match_reason: 'ref_partial' });
        continue;
      }
    }
    const pNeedle = partQ || refQ.toLowerCase();
    const valLow = meta.value.toLowerCase();
    const fpLow = meta.footprint.toLowerCase();
    const libLow = meta.lib_id.toLowerCase();
    if (valLow === pNeedle || fpLow === pNeedle || libLow === pNeedle || uRef.toLowerCase() === pNeedle) {
      out.push({ ...meta, match_reason: 'part_exact' });
    } else if (valLow.includes(pNeedle) || fpLow.includes(pNeedle) || libLow.includes(pNeedle)) {
      out.push({ ...meta, match_reason: 'part_substring' });
    } else if (
      categoryMatcher &&
      (categoryMatcher.refPrefix.test(uRef) || categoryMatcher.metaPattern.test(`${fpLow} ${libLow} ${valLow}`))
    ) {
      out.push({ ...meta, match_reason: 'part_substring' });
    }
  }

  const rank: Record<EcadPartMatch['match_reason'], number> = {
    ref_exact: 0,
    part_exact: 1,
    ref_partial: 2,
    part_substring: 3,
  };
  out.sort((a, b) => rank[a.match_reason] - rank[b.match_reason] || a.ref.localeCompare(b.ref));
  return out;
}

const LAYER_ALIAS_PAIRS: Array<[string, string]> = [
  ['f.silks', 'f.silkscreen'],
  ['b.silks', 'b.silkscreen'],
  ['f.crtyd', 'f.courtyard'],
  ['b.crtyd', 'b.courtyard'],
  ['dwgs.user', 'user.drawings'],
  ['cmts.user', 'user.comments'],
  ['eco1.user', 'user.eco1'],
  ['eco2.user', 'user.eco2'],
];

/**
 * Maps requested KiCad layer names (case-insensitive or alias forms like F.SilkS <-> F.Silkscreen)
 * to the canonical layer names present in the active board.
 */
function findRenderedLayerKey(
  rendered: Record<string, string>,
  layerName: string
): string | null {
  if (rendered[layerName]) return layerName;
  const low = layerName.toLowerCase();
  for (const key of Object.keys(rendered)) {
    if (key.toLowerCase() === low && rendered[key]) return key;
  }
  for (const [a, b] of LAYER_ALIAS_PAIRS) {
    const alt = low === a ? b : low === b ? a : null;
    if (alt) {
      for (const key of Object.keys(rendered)) {
        if (key.toLowerCase() === alt && rendered[key]) return key;
      }
    }
  }
  return null;
}

export function resolveRequestedLayers(
  requested: string[],
  availableLayers: string[]
): { matched: string[]; unknown: string[] } {
  const byLower = new Map<string, string>();
  for (const name of availableLayers) {
    byLower.set(name.toLowerCase(), name);
  }
  const aliasMap = new Map<string, string>();
  for (const [a, b] of LAYER_ALIAS_PAIRS) {
    aliasMap.set(a, b);
    aliasMap.set(b, a);
  }

  const matched: string[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();

  for (const raw of requested) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    const direct = byLower.get(low);
    const aliasName = aliasMap.get(low);
    const viaAlias = aliasName ? byLower.get(aliasName) : undefined;
    const resolved = direct || viaAlias;
    if (resolved) {
      if (!seen.has(resolved)) {
        seen.add(resolved);
        matched.push(resolved);
      }
    } else if (!availableLayers.length) {
      if (!seen.has(clean)) {
        seen.add(clean);
        matched.push(clean);
      }
    } else {
      unknown.push(clean);
    }
  }

  return { matched, unknown };
}

export async function applyEcadCameraCommand(
  tab: EcadActiveTab,
  cmd: EcadCameraCommand
): Promise<{ ok: boolean; telemetry?: EcadCameraTelemetry; summary: string }> {
  const ctrl = getEcadViewerController(tab);
  if (!ctrl) {
    return { ok: false, summary: `controller for ${tab} unavailable` };
  }
  const telemetry = await ctrl.applyCamera(cmd);
  const desc =
    tab === 'pcb_3d'
      ? `az=${telemetry.azimuth_deg}° el=${telemetry.elevation_deg}° dist=${telemetry.distance}`
      : `cx=${telemetry.cx} cy=${telemetry.cy} zoom=${telemetry.zoom_pct}%`;
  return { ok: true, telemetry, summary: desc };
}

export async function waitForEcadTabReady(
  tab: EcadActiveTab,
  timeoutMs = 3500,
  requiredLayers?: string[]
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  window.dispatchEvent(new CustomEvent('arc-ecad-ensure-tab-mounted', { detail: { tab } }));
  const deadline = Date.now() + Math.max(100, timeoutMs);
  while (Date.now() < deadline) {
    const ctrl = getEcadViewerController(tab);
    if (ctrl && ctrl.isReady(requiredLayers)) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return Boolean(getEcadViewerController(tab)?.isReady(requiredLayers));
}

export interface PrepareEcadCaptureArgs {
  file?: string;
  project_path?: string;
  tab?: EcadActiveTab;
  ref?: string;
  part?: string;
  part_number?: string;
  net?: string;
  xray?: boolean;
  transparent?: boolean;
  show_parts?: boolean;
  spotlight?: boolean;
  dim_others?: boolean;
  side?: 'top' | 'bottom' | 'all';
  layers?: string[];
  layer?: string;
  isolate_layer?: string;
  layer_mode?: 'all' | 'shift' | 'separate';
  shift_index?: number;
  stack_3d?: boolean;
  sheet_index?: number;
  surroundings?: number;
  force_render?: boolean;
  compare_mode?: '3d_pcb' | 'pcb_layers' | 'off';
  left_layer?: string;
  right_layer?: string;
  position_mm?: [number, number];
  offset_mm?: number;
  pan_mm?: [number, number];
  camera?: EcadCameraCommand;
}

export async function prepareEcadForCapture(
  args: PrepareEcadCaptureArgs
): Promise<{
  tab: EcadActiveTab;
  resolvedRef: string | null;
  matches: EcadPartMatch[];
  telemetry?: EcadCameraTelemetry;
  matchedLayers?: string[];
  unknownLayers?: string[];
}> {
  const { useEcadStore } = await import('../../stores/ecadStore');
  let store = useEcadStore.getState();

  const filePath = (args.file || args.project_path || '').trim();
  const compareMode = args.compare_mode || args.camera?.compare_mode;
  const hasLayerRequest = Boolean(
    (!compareMode || compareMode === 'off') &&
      (args.layer ||
        args.isolate_layer ||
        (Array.isArray(args.layers) && args.layers.length > 0) ||
        args.layer_mode ||
        typeof args.stack_3d === 'boolean')
  );
  let targetTab: EcadActiveTab =
    args.tab ||
    (compareMode === '3d_pcb'
      ? 'pcb_3d'
      : compareMode === 'pcb_layers'
        ? 'pcb_2d'
        : hasLayerRequest
          ? 'pcb_2d'
          : store.activeTab || 'pcb_3d');

  if (filePath) {
    const lower = filePath.toLowerCase();
    const alreadyOpen =
      store.pcb3dGlbPath === filePath ||
      store.project?.pro_path === filePath ||
      store.project?.root_sch_path === filePath ||
      store.project?.pcb_path === filePath;
    if (!alreadyOpen) {
      if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
        await store.openGlbFile(filePath, { silent: true });
        targetTab = 'pcb_3d';
      } else {
        const prefTab: EcadActiveTab = args.tab
          ? args.tab
          : hasLayerRequest
            ? 'pcb_2d'
            : lower.endsWith('.kicad_sch')
              ? 'schematic'
              : lower.endsWith('.kicad_pcb')
                ? 'pcb_2d'
                : 'schematic';
        await store.openProject(filePath, { preferredTab: prefTab, silent: true });
        targetTab = args.tab || useEcadStore.getState().activeTab || prefTab;
      }
      store = useEcadStore.getState();
    } else if (!args.tab) {
      if (lower.endsWith('.glb') || lower.endsWith('.gltf')) targetTab = 'pcb_3d';
      else if (lower.endsWith('.kicad_sch')) targetTab = 'schematic';
      else if (hasLayerRequest) targetTab = 'pcb_2d';
    }
  }

  let requestedSheetIndex: number | undefined;
  if (targetTab === 'schematic' && /\.kicad_sch$/i.test(filePath)) {
    const pathKey = (path: string) => {
      const normalized = path.replace(/\\/g, '/');
      return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
    };
    const key = pathKey(filePath);
    const sheets = store.project?.sheets || [];
    const index = sheets.findIndex((sheet) => pathKey(sheet) === key);
    if (index >= 0) requestedSheetIndex = index;
    else if (store.project?.root_sch_path && pathKey(store.project.root_sch_path) === key) requestedSheetIndex = 0;
    else {
      const fileName = key.split('/').pop();
      const baseIdx = fileName ? sheets.findIndex((sheet) => pathKey(sheet).split('/').pop() === fileName) : -1;
      if (baseIdx >= 0) requestedSheetIndex = baseIdx;
      else if (fileName && store.project?.root_sch_path && pathKey(store.project.root_sch_path).split('/').pop() === fileName) requestedSheetIndex = 0;
      else throw new Error(`The Circuit viewer did not open the requested schematic: ${filePath}`);
    }
  }

  // Flush any pending post-mutation refresh before resolving fresh 2D/3D renders
  if (store.project?.pcb_path && targetTab !== 'schematic') {
    await store.flushRefresh();
    store = useEcadStore.getState();
  }

  // Explicit captures resolve against current board/schematic bytes in background so captures never flash loading overlays.
  if (targetTab === 'schematic' && (args.force_render || store.schematicSvgs.length === 0) && store.project?.root_sch_path) {
    await store.renderSchematic(false, { background: true });
    const renderError = useEcadStore.getState().lastError;
    if (filePath && renderError) throw new Error(`Schematic capture failed: ${renderError}`);
  } else if (targetTab === 'pcb_2d' && store.project?.pcb_path) {
    const has2d = Boolean(store.pcb2dResult?.named_layers && Object.keys(store.pcb2dResult.named_layers).length > 0);
    if (args.force_render || !has2d) {
      await store.renderPcb2d(false, { background: true });
    }
  } else if (targetTab === 'pcb_3d' && store.project?.pcb_path) {
    if (args.force_render || !store.pcb3dGlbPath) {
      await store.renderPcb3d(false, { background: true });
    }
    if (compareMode === '3d_pcb') {
      const has2d = Boolean(store.pcb2dResult?.named_layers && Object.keys(store.pcb2dResult.named_layers).length > 0);
      if (args.force_render || !has2d) {
        await store.renderPcb2d(false, { background: true });
      }
    }
  }
  store = useEcadStore.getState();

  const partQuery = args.part_number || args.part;
  const matches = resolveEcadPartMatches(
    { ref: args.ref, part: partQuery, side: args.side },
    store.project,
    store.netlist
  );
  const resolvedRef = (matches[0]?.ref || args.ref || '').trim().toUpperCase() || null;

  if (typeof args.sheet_index === 'number' && args.sheet_index >= 0) {
    store.setActiveSheetIndex(args.sheet_index);
  } else if (requestedSheetIndex !== undefined) {
    store.setActiveSheetIndex(requestedSheetIndex);
  } else if (targetTab === 'schematic' && matches[0]?.sheet_index !== null && matches[0]?.sheet_index !== undefined) {
    if (matches[0].sheet_index !== store.activeSheetIndex) {
      store.setActiveSheetIndex(matches[0].sheet_index);
    }
  }

  // Apply component or net selection BEFORE layer/side overrides so explicit layer filters win cleanly
  if (resolvedRef) {
    store.selectRef(resolvedRef);
  } else if (args.ref === null) {
    store.selectRef(null);
  }
  if (args.net) {
    store.selectNet(args.net);
  }

  if (args.side && ['top', 'bottom', 'all'].includes(args.side)) {
    store.setPcb2dSideMode(args.side);
  }

  // 3D Visual Modes: Transparent / X-Ray, Parts Visibility, Spotlight / Dim Others
  const xrayMode = typeof args.transparent === 'boolean' ? args.transparent : args.xray;
  if (typeof xrayMode === 'boolean') {
    store.setPcb3dXray(xrayMode);
  }
  if (typeof args.show_parts === 'boolean') {
    store.setPcb3dShowParts(args.show_parts);
  }
  const spotlightMode = typeof args.spotlight === 'boolean' ? args.spotlight : args.dim_others;
  if (typeof spotlightMode === 'boolean') {
    store.setPcb3dDimOthers(spotlightMode);
  }

  // 2D PCB Specific KiCad Layer Selection & Layer Mode (`all` | `shift` | `separate` + `stack_3d`)
  let matchedLayers: string[] | undefined;
  let unknownLayers: string[] | undefined;
  const rawRequestedLayers: string[] = [];
  if (args.isolate_layer) rawRequestedLayers.push(args.isolate_layer);
  if (args.layer) rawRequestedLayers.push(args.layer);
  if (Array.isArray(args.layers)) rawRequestedLayers.push(...args.layers);

  if (rawRequestedLayers.length > 0 && (!compareMode || compareMode === 'off')) {
    const projectLayers = (store.project?.pcb_layers || []).map((l) => l.canonical_name);
    const renderedLayers = Object.keys(store.pcb2dResult?.named_layers || {});
    const allKnown = Array.from(new Set([...projectLayers, ...renderedLayers]));
    const res = resolveRequestedLayers(rawRequestedLayers, allKnown);
    matchedLayers = res.matched;
    unknownLayers = res.unknown.length > 0 ? res.unknown : undefined;

    if (matchedLayers.length > 0) {
      const nextVis: Record<string, boolean> = {};
      for (const name of allKnown) {
        nextVis[name] = matchedLayers.includes(name);
      }
      const rendered = useEcadStore.getState().pcb2dResult?.named_layers || {};
      let missingRendered = false;
      for (const m of matchedLayers) {
        nextVis[m] = true;
        const rk = findRenderedLayerKey(rendered, m);
        if (rk) {
          nextVis[rk] = true;
        } else {
          missingRendered = true;
        }
      }
      useEcadStore.setState({ layerVisibility: nextVis });
      if (missingRendered && store.project?.pcb_path) {
        await store.renderPcb2d(false, { background: true });
      }
    }
  }

  if (typeof args.stack_3d === 'boolean') {
    store.setPcb2dStack3d(args.stack_3d);
  }
  if (args.layer_mode && ['all', 'shift', 'separate'].includes(args.layer_mode)) {
    store.setPcb2dLayerMode(args.layer_mode, args.shift_index);
  } else if (typeof args.shift_index === 'number') {
    store.setPcb2dLayerMode('shift', args.shift_index);
  }

  // Auto-select bottom camera angle in 3D if a bottom component is inspected with no explicit angle
  const effectiveCamera: EcadCameraCommand | undefined =
    args.camera ||
    resolvedRef ||
    compareMode ||
    args.left_layer ||
    args.right_layer ||
    args.position_mm ||
    typeof args.offset_mm === 'number' ||
    args.pan_mm ||
    typeof spotlightMode === 'boolean' ||
    typeof args.surroundings === 'number'
      ? {
          ref: resolvedRef,
          net: args.net || null,
          surroundings: args.surroundings,
          dim_others: spotlightMode,
          spotlight: spotlightMode,
          compare_mode: compareMode,
          left_layer: args.left_layer,
          right_layer: args.right_layer,
          position_mm: args.position_mm,
          offset_mm: args.offset_mm,
          pan_mm: args.pan_mm,
          animate: true,
          ...(args.camera || {}),
        }
      : undefined;

  if (
    effectiveCamera &&
    matches[0]?.side === 'bottom' &&
    !effectiveCamera.preset &&
    typeof effectiveCamera.azimuth_deg !== 'number' &&
    typeof effectiveCamera.elevation_deg !== 'number' &&
    !effectiveCamera.axis &&
    !effectiveCamera.camera_position &&
    effectiveCamera.compare_mode !== '3d_pcb' &&
    targetTab === 'pcb_3d'
  ) {
    effectiveCamera.azimuth_deg = 45;
    effectiveCamera.elevation_deg = -45;
  }

  await waitForEcadTabReady(targetTab, filePath ? 4500 : 1200, matchedLayers);

  // Give React one macrotask turn so X-Ray / Spotlight / LayerVisibility / Separate effects flush to WebGL/2D Canvas
  await new Promise((r) => setTimeout(r, 40));

  let telemetry: EcadCameraTelemetry | undefined;
  const ctrl = getEcadViewerController(targetTab);
  if (ctrl) {
    if (effectiveCamera) {
      telemetry = await ctrl.applyCamera(effectiveCamera);
    } else {
      ctrl.flushRender?.();
      telemetry = ctrl.getTelemetry();
    }
  }

  return { tab: targetTab, resolvedRef, matches, telemetry, matchedLayers, unknownLayers };
}


