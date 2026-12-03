/**
 * Requirement-to-Enclosure Agentic Orchestrator.
 * Translates a user's natural-language enclosure brief + active KiCad PCB metadata
 * into a deterministic manufacturing process, screwed/screwless mounting architecture,
 * feature checklist, and 5-stage self-verifying execution directive for the MCAD agent.
 */

export type EnclosureProcess =
  | 'fdm_3d_print'
  | 'sla_resin'
  | 'cnc_aluminum'
  | 'injection_mold';

export type EnclosureMountingArchetype =
  | 'brass_heatset_standoffs'
  | 'self_tapping_bosses'
  | 'screwless_edge_cradle_ribs'
  | 'screwless_slide_rails'
  | 'screwless_snap_clamshell';

export interface ActivePcbContext {
  pcbPath: string | null;
  pcbStepPath?: string | null;
  pcbGlbPath?: string | null;
  boardWidthMm?: number;
  boardHeightMm?: number;
  mountingHoleCount: number;
  connectorCount: number;
  buttonCount?: number;
  ledCount?: number;
  hasHotComponents?: boolean;
}

export interface EnclosureOrchestrationPlan {
  process: EnclosureProcess;
  mountingArchetype: EnclosureMountingArchetype;
  mountingRationale: string;
  finishPreset: string;
  wallThicknessMm: number;
  pcbClearanceMm: number;
  portClearanceMm: number;
  lipGapMm: number;
  requiredFeatures: string[];
  visualAuditViews: string[];
  agentDirective: string;
}

const PROCESS_DEFAULTS: Record<
  EnclosureProcess,
  { wall: number; pcbClr: number; portClr: number; lipGap: number; finish: string }
> = {
  fdm_3d_print:   { wall: 2.0, pcbClr: 0.4,  portClr: 0.5,  lipGap: 0.18, finish: 'matte_petg_charcoal' },
  sla_resin:      { wall: 1.6, pcbClr: 0.3,  portClr: 0.35, lipGap: 0.12, finish: 'sla_tough_resin' },
  cnc_aluminum:   { wall: 2.0, pcbClr: 0.25, portClr: 0.3,  lipGap: 0.08, finish: 'anodized_cnc_aluminum' },
  injection_mold: { wall: 2.0, pcbClr: 0.3,  portClr: 0.35, lipGap: 0.10, finish: 'matte_petg_charcoal' },
};

export function inferManufacturingProcess(userPrompt: string): EnclosureProcess {
  const q = (userPrompt || '').toLowerCase();
  if (/\b(?:cnc|aluminum|aluminium|milled|billet|metal)\b/.test(q)) return 'cnc_aluminum';
  if (/\b(?:sla|resin|msla|photopolymer|dlp)\b/.test(q)) return 'sla_resin';
  if (/\b(?:injection|molded|moulded|mass production|draft angle)\b/.test(q)) return 'injection_mold';
  return 'fdm_3d_print';
}

export function inferMountingArchetype(
  userPrompt: string,
  pcb: ActivePcbContext,
  process: EnclosureProcess
): { archetype: EnclosureMountingArchetype; rationale: string } {
  const q = (userPrompt || '').toLowerCase();
  const hasHoles = pcb.mountingHoleCount >= 2;

  if (/\b(?:slide|rails?|slots?|card guide|sleeve|extruded)\b/.test(q)) {
    return {
      archetype: 'screwless_slide_rails',
      rationale: 'User requested slide-in/rail assembly: internal U-channels (PCB_T + 0.4mm) with 45° lead-in funnel & rear stop, zero screws.',
    };
  }
  if (/\b(?:no screws?|screwless|without screws?|snaps?|clips?|tool[- ]?free|cradle|friction)\b/.test(q)) {
    if (!hasHoles) {
      return {
        archetype: 'screwless_edge_cradle_ribs',
        rationale: 'Screwless requested on a hole-free PCB: perimeter 1.5mm L-ledge cradle + top-lid clamping ribs (0.15mm crush pads) + snap clamshell.',
      };
    }
    return {
      archetype: 'screwless_snap_clamshell',
      rationale: 'Screwless snap-together requested: corner alignment pins + stepped lip-and-groove + low-strain cantilever snap hooks.',
    };
  }
  if (!hasHoles) {
    return {
      archetype: 'screwless_edge_cradle_ribs',
      rationale: 'PCB has < 2 mounting holes: automatically selected screwless perimeter edge cradle + lid downward hold-down ribs + snap clamshell.',
    };
  }
  if (/\b(?:self[- ]?tap|plastic screw|no brass|no insert|direct screw)\b/.test(q)) {
    return {
      archetype: 'self_tapping_bosses',
      rationale: 'Direct plastic screws requested without brass hardware: gusseted bosses with 0.8x nominal pilot bores.',
    };
  }
  if (process === 'cnc_aluminum' || /\b(?:brass|heat[- ]?set|insert|rugged|serviceable|industrial)\b/.test(q)) {
    return {
      archetype: 'brass_heatset_standoffs',
      rationale: 'Production-grade serviceable mounting: Ruthex/McMaster brass heat-set insert standoffs (M2:6.4mm / M2.5:7.0mm / M3:7.8mm OD) with 0.6mm root fillets.',
    };
  }
  return {
    archetype: 'brass_heatset_standoffs',
    rationale: 'PCB defines mounting holes: default production standard is brass heat-set insert standoffs + stepped lip-and-groove clamshell.',
  };
}

/**
 * Generates the complete deterministic PCB-to-Enclosure execution plan & agent directive.
 */
export function buildEnclosureOrchestrationPlan(
  userPrompt: string,
  pcb: ActivePcbContext
): EnclosureOrchestrationPlan {
  const process = inferManufacturingProcess(userPrompt);
  const defaults = PROCESS_DEFAULTS[process];
  const { archetype, rationale } = inferMountingArchetype(userPrompt, pcb, process);
  const wantsClearLid = /\b(?:clear|transparent|frosted|see[- ]?through|window)\b/i.test(userPrompt || '');
  const finishPreset = wantsClearLid ? 'frosted_translucent_lid' : defaults.finish;

  const features: string[] = [
    `Normalize KiCad PCB sheet origin -> centered (0, 0, WALL_BOTTOM + STANDOFF_H) with >= 1.8mm bottom THT clearance`,
    `Mounting: ${archetype} (${rationale})`,
    `Perimeter lip-and-groove light-tight interlock (${defaults.lipGap}mm radial fit gap)`,
  ];
  if (pcb.connectorCount > 0) {
    features.push(`Overshot (+1.2mm) perimeter cutouts for all ${pcb.connectorCount} PCB connector(s) with +${defaults.portClr}mm clearance & cable-overmold outer bezel`);
  }
  if ((pcb.buttonCount ?? 0) > 0) {
    features.push(`Integrated U-slot flexure tactile buttons (0.4mm slot + internal actuator pin + over-travel stop) for ${pcb.buttonCount} switch(es)`);
  }
  if ((pcb.ledCount ?? 0) > 0) {
    features.push(`1.85mm clear-filament LED lightpipe bores + entry cones over ${pcb.ledCount} LED(s)`);
  }
  if (pcb.hasHotComponents || /\b(?:vents?|cooling|cool|thermal|airflow|slots?)\b/i.test(userPrompt || '')) {
    features.push(`45°-printable thermal vent grilles aligned over power/MCU heat zones`);
  }

  const visualAuditViews = ['iso_front', 'iso_rear', 'pcb_split_cutaway', 'top', 'exploded_audit'];
  const pcbRef = pcb.pcbPath ? `Active KiCad PCB: ${pcb.pcbPath}` : 'No .kicad_pcb path attached (request/locate project .kicad_pcb first)';
  const stepNote = pcb.pcbStepPath ? `PCB STEP for collision audit: ${pcb.pcbStepPath}` : 'Export PCB STEP via mcad_export_pcb_step for exact 3D interference verification';

  const agentDirective = [
    `[ARC PCB-TO-ENCLOSURE PRODUCTION ORCHESTRATION]`,
    pcbRef,
    stepNote,
    `Target Process: ${process} | Wall: ${defaults.wall}mm | PCB Clearance: ${defaults.pcbClr}mm | Port Clearance: ${defaults.portClr}mm | Finish: ${finishPreset}`,
    `Mounting Strategy: ${archetype} — ${rationale}`,
    `Mandatory Execution Sequence:`,
    `  1. Call mcad_pcb_datums on the .kicad_pcb and normalize coordinates via enclosure_primitives.normalize_pcb_datums (0.00mm origin drift).`,
    `  2. Keep the real KiCad PCB loaded as the locked Reference PCB co-assembly layer so it sits flush on standoffs/cradle.`,
    `  3. Author a top-level parameterized build123d script implementing: ${features.join('; ')}. Apply cosmetic fillets LAST after all Mode.SUBTRACT cuts.`,
    `  4. Run atomic mcad_build_and_verify (compile + PCB 0.0mm³ collision check + XZ/YZ dimensioned SVG cutaway + DFM score == 100).`,
    `  5. Capture visual critique batch [${visualAuditViews.join(', ')}] via mcadCaptureBridge; verify wall thickness, port alignment, standoff seating & zero floating geometry; loop until 0 defects; export .step + .stl + .glb.`,
  ].join('\n');

  return {
    process,
    mountingArchetype: archetype,
    mountingRationale: rationale,
    finishPreset,
    wallThicknessMm: defaults.wall,
    pcbClearanceMm: defaults.pcbClr,
    portClearanceMm: defaults.portClr,
    lipGapMm: defaults.lipGap,
    requiredFeatures: features,
    visualAuditViews,
    agentDirective,
  };
}
