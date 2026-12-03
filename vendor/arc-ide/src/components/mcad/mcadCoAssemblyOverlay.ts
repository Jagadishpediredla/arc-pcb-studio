/**
 * Dual-Layer Reference PCB + Enclosure Co-Assembly Manager & PBR Finish Presets.
 * Keeps the imported KiCad PCB 3D model seated accurately inside the enclosure viewport
 * across iterative enclosure rebuilds with zero origin drift and zero re-tessellation.
 */

export type McadFinishPresetId =
  | 'matte_petg_charcoal'
  | 'frosted_translucent_lid'
  | 'anodized_cnc_aluminum'
  | 'sla_tough_resin'
  | 'fr4_pcb_emerald'
  | 'brass_heatset_gold';

export interface McadFinishPreset {
  id: McadFinishPresetId;
  label: string;
  colorHex: number;
  roughness: number;
  metalness: number;
  opacity: number;
  transparent: boolean;
}

export const MCAD_FINISH_PRESETS: Record<McadFinishPresetId, McadFinishPreset> = {
  matte_petg_charcoal: {
    id: 'matte_petg_charcoal',
    label: 'Matte PETG Charcoal',
    colorHex: 0x26303d,
    roughness: 0.54,
    metalness: 0.08,
    opacity: 1.0,
    transparent: false,
  },
  frosted_translucent_lid: {
    id: 'frosted_translucent_lid',
    label: 'Frosted Translucent Lid',
    colorHex: 0xcbd5e1,
    roughness: 0.34,
    metalness: 0.05,
    opacity: 0.42,
    transparent: true,
  },
  anodized_cnc_aluminum: {
    id: 'anodized_cnc_aluminum',
    label: 'Bead-Blasted CNC Aluminum',
    colorHex: 0x94a3b8,
    roughness: 0.28,
    metalness: 0.84,
    opacity: 1.0,
    transparent: false,
  },
  sla_tough_resin: {
    id: 'sla_tough_resin',
    label: 'SLA Tough Matte Resin',
    colorHex: 0x334155,
    roughness: 0.42,
    metalness: 0.04,
    opacity: 1.0,
    transparent: false,
  },
  fr4_pcb_emerald: {
    id: 'fr4_pcb_emerald',
    label: 'FR4 Soldermask Emerald',
    colorHex: 0x059669,
    roughness: 0.38,
    metalness: 0.25,
    opacity: 1.0,
    transparent: false,
  },
  brass_heatset_gold: {
    id: 'brass_heatset_gold',
    label: 'Knurled Brass Insert',
    colorHex: 0xeab308,
    roughness: 0.24,
    metalness: 0.88,
    opacity: 1.0,
    transparent: false,
  },
};

export interface PcbSeatingInput {
  pcbBboxMinMm: [number, number, number];
  pcbBboxMaxMm: [number, number, number];
  wallBottomMm: number;
  standoffHeightMm: number;
  /** True when Three.js viewport uses Y-up while CAD/KiCad uses Z-up */
  viewportIsYUp?: boolean;
}

export interface PcbSeatingTransform {
  cadTranslationMm: [number, number, number];
  viewportPositionMm: [number, number, number];
  pcbCenterCadMm: [number, number, number];
  pcbZBottomMm: number;
  boardSizeMm: [number, number, number];
}

/**
 * Computes exact translation needed to seat a KiCad PCB 3D asset centered at (0, 0)
 * resting flush on top of the enclosure standoffs/cradle (Z = wallBottomMm + standoffHeightMm).
 */
export function computePcbSeatingTransform(input: PcbSeatingInput): PcbSeatingTransform {
  const [minX, minY, minZ] = input.pcbBboxMinMm;
  const [maxX, maxY, maxZ] = input.pcbBboxMaxMm;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const pcbZBottom = Number((input.wallBottomMm + input.standoffHeightMm).toFixed(3));

  const tx = Number((-cx).toFixed(3));
  const ty = Number((-cy).toFixed(3));
  const tz = Number((pcbZBottom - minZ).toFixed(3));

  const yUp = input.viewportIsYUp !== false;
  const viewportPositionMm: [number, number, number] = yUp
    ? [tx, tz, -ty]
    : [tx, ty, tz];

  return {
    cadTranslationMm: [tx, ty, tz],
    viewportPositionMm,
    pcbCenterCadMm: [Number(cx.toFixed(3)), Number(cy.toFixed(3)), Number(((minZ + maxZ) * 0.5).toFixed(3))],
    pcbZBottomMm: pcbZBottom,
    boardSizeMm: [
      Number(Math.max(0, maxX - minX).toFixed(3)),
      Number(Math.max(0, maxY - minY).toFixed(3)),
      Number(Math.max(0, maxZ - minZ).toFixed(3)),
    ],
  };
}

export interface CoAssemblyState {
  referencePcbUrl: string | null;
  referencePcbVisible: boolean;
  enclosureModelUrl: string | null;
  enclosureFinish: McadFinishPresetId;
  seatingTransform: PcbSeatingTransform | null;
  housingGhostOpacity: number;
}

export function createInitialCoAssemblyState(): CoAssemblyState {
  return {
    referencePcbUrl: null,
    referencePcbVisible: true,
    enclosureModelUrl: null,
    enclosureFinish: 'matte_petg_charcoal',
    seatingTransform: null,
    housingGhostOpacity: 1.0,
  };
}

export function applyEnclosureUpdatePreservingPcb(
  prev: CoAssemblyState,
  enclosureModelUrl: string,
  finish?: McadFinishPresetId
): CoAssemblyState {
  return {
    ...prev,
    enclosureModelUrl,
    enclosureFinish: finish ?? prev.enclosureFinish,
    // Keep referencePcbUrl, visibility, and seatingTransform intact across enclosure rebuilds!
  };
}
