/**
 * Industry-Standard 5-Stage Production MCAD & Enclosure Lifecycle.
 * Mirrors the deterministic stage-gate architecture used in ARC PCB design,
 * combining parametric B-Rep engineering with automated technical + visual verification loops.
 */

export type McadStageId =
  | 'mcad_stage_1_spec_datums'
  | 'mcad_stage_2_shell_architecture'
  | 'mcad_stage_3_features_cutouts'
  | 'mcad_stage_4_fit_dfm_audit'
  | 'mcad_stage_5_visual_export';

export type McadManufacturingProcess =
  | 'fdm_3d_print'
  | 'sla_resin'
  | 'cnc_aluminum'
  | 'injection_mold';

export type McadVisualViewAngle =
  | 'iso_front'
  | 'iso_rear'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'section_xz'
  | 'section_yz'
  | 'xray'
  | 'translucent'
  | 'exploded';

export interface McadStageDefinition {
  id: McadStageId;
  order: number;
  title: string;
  goal: string;
  requiredTools: string[];
  exitCriteria: string[];
  onFailureBackPropagateTo: McadStageId;
}

export const MCAD_STAGE_ORDER: readonly McadStageId[] = [
  'mcad_stage_1_spec_datums',
  'mcad_stage_2_shell_architecture',
  'mcad_stage_3_features_cutouts',
  'mcad_stage_4_fit_dfm_audit',
  'mcad_stage_5_visual_export',
] as const;

export const MCAD_STAGES: Record<McadStageId, McadStageDefinition> = {
  mcad_stage_1_spec_datums: {
    id: 'mcad_stage_1_spec_datums',
    order: 1,
    title: 'Stage 1 — PCB Mechanical Datums & Manufacturing Process Spec',
    goal: 'Extract exact PCB outline, mounting holes, perimeter connector cutouts, THT protrusion & component keepout heights, and lock target manufacturing process DFM tolerances.',
    requiredTools: ['mcad_pcb_datums'],
    exitCriteria: [
      'Board dimensions (width, height, thickness) and tallest top/bottom component heights locked',
      'Manufacturing process selected (fdm_3d_print | sla_resin | cnc_aluminum | injection_mold)',
      'Wall thickness, radial PCB clearance, standoff height, and split-Z plane computed',
    ],
    onFailureBackPropagateTo: 'mcad_stage_1_spec_datums',
  },
  mcad_stage_2_shell_architecture: {
    id: 'mcad_stage_2_shell_architecture',
    order: 2,
    title: 'Stage 2 — Parametric Clamshell & Split-Line Architecture',
    goal: 'Build top-level parameterized base + lid solids with lip-and-groove interlock, zero-error static script lint, and watertight B-Rep topology.',
    requiredTools: ['mcad_plan_enclosure', 'mcad_build_and_verify'],
    exitCriteria: [
      'Pre-build build123d static linter passes with 0 errors',
      'Primary shell/clamshell compiles cleanly in OpenCASCADE with positive volume and watertight mesh',
      'Outer envelope accommodates PCB + clearance + 2x wall thickness',
    ],
    onFailureBackPropagateTo: 'mcad_stage_1_spec_datums',
  },
  mcad_stage_3_features_cutouts: {
    id: 'mcad_stage_3_features_cutouts',
    order: 3,
    title: 'Stage 3 — Standoffs, Heat-Set Bosses, Port Cutouts & Vents',
    goal: 'Add aligned PCB mounting standoffs/bosses, overshot perimeter connector cutouts, tactile button/LED lightpipe openings, thermal vents, and cosmetic fillets LAST.',
    requiredTools: ['mcad_build', 'mcad_find_features'],
    exitCriteria: [
      'All PCB mounting holes matched by cylindrical standoff/insert bosses',
      'All perimeter connectors have overshot cutouts with >= 0.4mm clearance',
      'Cosmetic fillets/chamfers applied AFTER boolean cuts without OCCT errors',
    ],
    onFailureBackPropagateTo: 'mcad_stage_2_shell_architecture',
  },
  mcad_stage_4_fit_dfm_audit: {
    id: 'mcad_stage_4_fit_dfm_audit',
    order: 4,
    title: 'Stage 4 — Interference Clearance, Cross-Section & Process DFM Audit',
    goal: 'Mathematically verify zero collisions (0.0 mm³ interference), adequate PCB/port clearance, process DFM rules, and 2D dimensioned SVG cutaway geometry.',
    requiredTools: ['mcad_drc_check', 'mcad_clearance', 'mcad_cross_section'],
    exitCriteria: [
      'mcad_clearance passes with 0 collisions and min_distance >= required_clearance',
      'Dimensioned 2D SVG cross-section generated and verified at PCB/split plane',
      'Post-build 3D geometry & DFM linter passes with 0 errors',
    ],
    onFailureBackPropagateTo: 'mcad_stage_3_features_cutouts',
  },
  mcad_stage_5_visual_export: {
    id: 'mcad_stage_5_visual_export',
    order: 5,
    title: 'Stage 5 — Multi-Angle Visual Critique Loop & Production Export',
    goal: 'Visually inspect multi-angle 3D renders + cutaway for floating bosses, misaligned ports, or thin webs; iterate until zero defects, then export STEP + STL + GLB.',
    requiredTools: ['mcad_capture_views', 'mcad_export'],
    exitCriteria: [
      'At least 3 distinct visual views inspected (including >= 1 cutaway/section view)',
      'Zero unresolved visual critique defects',
      'Production artifacts exported (.step for CNC/tooling, .stl for 3D print, .glb for live preview)',
    ],
    onFailureBackPropagateTo: 'mcad_stage_3_features_cutouts',
  },
};

export const RECOMMENDED_VISUAL_AUDIT_SEQUENCE: readonly McadVisualViewAngle[] = [
  'iso_front',
  'xray',
  'translucent',
  'section_xz',
  'exploded',
] as const;

export function getNextMcadStage(current: McadStageId): McadStageId | null {
  const idx = MCAD_STAGE_ORDER.indexOf(current);
  if (idx < 0 || idx >= MCAD_STAGE_ORDER.length - 1) return null;
  return MCAD_STAGE_ORDER[idx + 1];
}
