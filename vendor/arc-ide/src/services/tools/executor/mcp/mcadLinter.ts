/**
 * MCAD Static Script Linter + Post-Build 3D Geometry & DFM Linter (MCAD_LINT_001..014).
 * Catches OpenCASCADE/build123d failure modes BEFORE kernel execution and verifies
 * watertightness, clearances, wall thickness, mounting features, and process DFM AFTER build.
 */

export type McadProcessId = 'fdm_3d_print' | 'sla_resin' | 'cnc_aluminum' | 'injection_mold';

export interface McadLintDiagnostic {
  ruleId: string;
  severity: 'error' | 'warning' | 'suggestion';
  stage: 'pre_build' | 'post_build' | 'dfm';
  title: string;
  message: string;
  suggestedFix: string;
}

export interface McadLintReport {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  suggestionCount: number;
  scoreOutOf100: number;
  diagnostics: McadLintDiagnostic[];
}

const MIN_WALL_BY_PROCESS: Record<McadProcessId, number> = {
  fdm_3d_print: 1.2,
  sla_resin: 0.8,
  cnc_aluminum: 1.0,
  injection_mold: 1.2,
};

function parseFirstNumericVar(script: string, names: string[]): number | null {
  for (const name of names) {
    const re = new RegExp(`(?:^|\\n)\\s*${name}\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)`, 'i');
    const m = script.match(re);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

/**
 * Pre-Build Static `build123d` Script Linter (MCAD_LINT_001..007 + process checks).
 * Runs in <1ms before OpenCASCADE execution to prevent OCCT crashes & API hallucinations.
 */
export function lintBuild123dScript(
  script: string,
  process: McadProcessId = 'fdm_3d_print'
): McadLintReport {
  const diagnostics: McadLintDiagnostic[] = [];
  const src = script || '';

  // MCAD_LINT_001: Must assign `result` or `assembly`
  const hasOutputBinding =
    /(?:^|\n)\s*(?:result|assembly)\s*=/.test(src) ||
    /\bwith\s+BuildPart\s*\([^)]*\)\s+as\s+(?:result|assembly)\b/.test(src);
  if (!hasOutputBinding) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_001_MISSING_OUTPUT_VAR',
      severity: 'error',
      stage: 'pre_build',
      title: 'Missing Required `result` or `assembly` Output Variable',
      message: 'mcad_build requires the script to assign the final Part/Compound to `result` or `assembly`.',
      suggestedFix: 'Assign `result = part_builder.part` or `assembly = Compound(children=[bottom, lid])` at the end of the script.',
    });
  }

  // MCAD_LINT_002: Detect CadQuery API hallucinations inside build123d scripts
  const cqMatch = src.match(/\b(?:cq\.Workplane|\.workplane\s*\(|\.cutThruAll\s*\(|\.cboreHole\s*\(|\.transformed\s*\(|import\s+cadquery)\b/);
  if (cqMatch) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_002_CADQUERY_API_HALLUCINATION',
      severity: 'error',
      stage: 'pre_build',
      title: `CadQuery Syntax "${cqMatch[0]}" Used in build123d Script`,
      message: 'ARC MCAD runs `build123d` (not CadQuery). Calling CadQuery fluent methods raises AttributeError/ImportError.',
      suggestedFix: 'Use build123d context builders (`with BuildPart():`, `with BuildSketch(Plane.XY):`, `extrude(..., mode=Mode.SUBTRACT)`, `CounterBoreHole(...)`).',
    });
  }

  // MCAD_LINT_003: Fillet/chamfer applied before boolean SUBTRACT or shell/offset
  const firstFilletIdx = src.search(/\b(?:fillet|chamfer)\s*\(/);
  const lastSubtractIdx = Math.max(
    src.lastIndexOf('Mode.SUBTRACT'),
    src.lastIndexOf('offset(')
  );
  if (firstFilletIdx >= 0 && lastSubtractIdx > firstFilletIdx) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_003_FILLET_BEFORE_BOOLEAN',
      severity: 'warning',
      stage: 'pre_build',
      title: 'Fillet/Chamfer Applied Before Boolean Cut or Shell',
      message: 'Applying fillets before Mode.SUBTRACT or shell/offset frequently triggers OpenCASCADE StdFail_NotDone topology failures.',
      suggestedFix: 'Move all cosmetic `fillet(...)` and `chamfer(...)` calls to the very end of the BuildPart block after all cuts and shells.',
    });
  }

  // MCAD_LINT_004: Fillet radius >= 48% of wall thickness -> OCCT self-intersection crash
  const wallMm = parseFirstNumericVar(src, ['WALL_THICKNESS', 'WALL_T', 'WALL', 'wall_thickness', 'wall_mm']);
  const filletMatches = Array.from(src.matchAll(/\bfillet\s*\([^\n]*?radius\s*=\s*([0-9]+(?:\.[0-9]+)?)/g));
  if (wallMm !== null && wallMm > 0) {
    for (const fm of filletMatches) {
      const r = Number(fm[1]);
      if (Number.isFinite(r) && r >= wallMm * 0.48 && r < wallMm * 2.5) {
        const callText = fm[0];
        if (!/Axis\.Z|vertical/i.test(callText)) {
          diagnostics.push({
            ruleId: 'MCAD_LINT_004_FILLET_RADIUS_EXCEEDS_WALL',
            severity: 'error',
            stage: 'pre_build',
            title: `Fillet Radius (${r}mm) Risks Collapsing ${wallMm}mm Wall`,
            message: `Global/shell fillet radius ${r}mm >= 48% of wall thickness (${wallMm}mm), which causes OpenCASCADE BRepFilletAPI StdFail_NotDone.`,
            suggestedFix: `Keep shell/lip edge fillets <= ${(wallMm * 0.4).toFixed(2)}mm, or restrict large radii strictly to vertical edges (.edges().filter_by(Axis.Z)).`,
          });
          break;
        }
      }
    }

    // MCAD_LINT_006: Wall thickness below process DFM minimum
    const minWall = MIN_WALL_BY_PROCESS[process];
    if (wallMm < minWall) {
      diagnostics.push({
        ruleId: 'MCAD_LINT_006_THIN_WALL_BELOW_DFM',
        severity: 'error',
        stage: 'dfm',
        title: `Wall Thickness ${wallMm}mm Below ${process} Minimum (${minWall}mm)`,
        message: `Wall thickness ${wallMm}mm is too thin for ${process} (minimum ${minWall}mm to avoid warping/delamination/chatter).`,
        suggestedFix: `Increase WALL_THICKNESS to >= ${minWall.toFixed(1)}mm (recommended 2.0mm).`,
      });
    }
  }

  // MCAD_LINT_005: Detect exact-wall boolean cut without overshoot
  if (/extrude\s*\([^)]*amount\s*=\s*(?:WALL_THICKNESS|WALL_T|wall_thickness|wall_mm)\b[^)]*mode\s*=\s*Mode\.SUBTRACT/.test(src)) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_005_ZERO_THICKNESS_BOOLEAN',
      severity: 'warning',
      stage: 'pre_build',
      title: 'Boolean Cutout Depth Equals Wall Thickness (Coplanar Face Risk)',
      message: 'Cutting with amount == WALL_THICKNESS can leave zero-thickness skins in OpenCASCADE.',
      suggestedFix: 'Overshoot boolean cuts by at least +0.5mm (e.g., `amount=WALL_THICKNESS + 1.0`, `both=True`).',
    });
  }

  // MCAD_LINT_007: Parametric best practice
  const hasParamHeader = /(?:WALL_THICKNESS|PCB_WIDTH|PCB_LENGTH|CLEARANCE|OUTER_W|BOX_W)/i.test(src);
  if (!hasParamHeader && src.length > 220) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_007_UNPARAMETERIZED_SCRIPT',
      severity: 'suggestion',
      stage: 'pre_build',
      title: 'Script Lacks Top-Level Named Parametric Constants',
      message: 'Hardcoding dimensions inline makes iterative DFM/clearance fixes error-prone.',
      suggestedFix: 'Define top-level constants (`PCB_WIDTH`, `PCB_LENGTH`, `WALL_THICKNESS`, `CLEARANCE_PCB`, `STANDOFF_H`) at the top of the script.',
    });
  }

  // MCAD_LINT_013 / 014: Process-specific script checks
  if (process === 'cnc_aluminum' && !/\b(?:fillet|RectangleRounded)\b/.test(src)) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_013_CNC_SHARP_INTERNAL_CORNER',
      severity: 'warning',
      stage: 'dfm',
      title: 'CNC Machining Requires Internal Corner Radii (>= 1.5mm)',
      message: 'No fillet or RectangleRounded detected for CNC aluminum pocket; rotating endmills cannot machine sharp 90deg internal corners.',
      suggestedFix: 'Use `RectangleRounded(..., radius >= 1.5)` or add `fillet(vertical_internal_edges, radius=1.5)`.',
    });
  }
  if (process === 'injection_mold' && !/\bdraft\s*\(/i.test(src)) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_014_INJECTION_MOLD_DRAFT_MISSING',
      severity: 'warning',
      stage: 'dfm',
      title: 'Injection Molding Requires Vertical Wall Draft (>= 1.0 deg)',
      message: 'No `draft(...)` operation detected; zero-draft vertical walls cause mold ejection galling and drag marks.',
      suggestedFix: 'Apply `draft(side_faces, Plane.XY, angle=1.0)` along the mold pull direction.',
    });
  }

  return buildReport(diagnostics);
}

export interface McadGeometryAuditInput {
  dimensionsMm?: [number, number, number];
  volumeMm3?: number;
  isWatertight?: boolean;
  openBoundaryEdges?: number;
  nonManifoldEdges?: number;
  cylindricalHoleCount?: number;
  clearance?: {
    hasCollision: boolean;
    minDistanceMm: number;
    requiredClearanceMm: number;
    interferenceVolumeMm3?: number;
  };
  pcbEnvelopeMm?: {
    widthMm: number;
    heightMm: number;
    requiredInnerZMm: number;
    wallThicknessMm: number;
    expectsMountingHoles?: boolean;
  };
}

/**
 * Post-Build 3D Geometry, Watertightness & PCB-Fit DFM Linter (MCAD_LINT_008..012).
 */
export function lintMcadGeometryReport(input: McadGeometryAuditInput): McadLintReport {
  const diagnostics: McadLintDiagnostic[] = [];

  // MCAD_LINT_008: Mesh watertightness & manifold check
  if (
    input.isWatertight === false ||
    (input.openBoundaryEdges ?? 0) > 0 ||
    (input.nonManifoldEdges ?? 0) > 0
  ) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_008_NON_WATERTIGHT_MESH',
      severity: 'error',
      stage: 'post_build',
      title: '3D Mesh Is Not Watertight / Manifold',
      message: `Mesh failed manifoldness (watertight=${String(input.isWatertight)}, openEdges=${input.openBoundaryEdges ?? 0}, nonManifold=${input.nonManifoldEdges ?? 0}).`,
      suggestedFix: 'Eliminate coplanar boolean cuts (overshoot by +0.5mm), remove self-intersecting fillets, and ensure all sketches are closed.',
    });
  }

  // MCAD_LINT_009: Zero or degenerate volume / dimensions
  const dims = input.dimensionsMm;
  const minDim = dims ? Math.min(dims[0], dims[1], dims[2]) : null;
  if ((input.volumeMm3 !== undefined && input.volumeMm3 <= 0.1) || (minDim !== null && minDim <= 0.05)) {
    diagnostics.push({
      ruleId: 'MCAD_LINT_009_ZERO_OR_DEGENERATE_VOLUME',
      severity: 'error',
      stage: 'post_build',
      title: 'Zero or Degenerate 3D Solid Volume',
      message: `Built solid has degenerate geometry (volume=${input.volumeMm3 ?? 'unknown'} mm³, dims=${dims ? dims.join('x') : 'unknown'} mm).`,
      suggestedFix: 'Check that Mode.SUBTRACT did not consume the entire solid and that all extrusions have non-zero amount.',
    });
  }

  // MCAD_LINT_010: PCB / Assembly interference or insufficient clearance
  if (input.clearance) {
    const c = input.clearance;
    if (c.hasCollision || (c.interferenceVolumeMm3 ?? 0) > 0.001 || c.minDistanceMm < c.requiredClearanceMm) {
      diagnostics.push({
        ruleId: 'MCAD_LINT_010_PCB_INTERFERENCE',
        severity: 'error',
        stage: 'post_build',
        title: c.hasCollision
          ? `3D Collision Detected (${(c.interferenceVolumeMm3 ?? 0).toFixed(2)} mm³ interference)`
          : `Clearance ${c.minDistanceMm.toFixed(2)}mm < Required ${c.requiredClearanceMm.toFixed(2)}mm`,
        message: `Clearance check failed: minDistance=${c.minDistanceMm.toFixed(2)}mm, required=${c.requiredClearanceMm.toFixed(2)}mm, collision=${c.hasCollision}.`,
        suggestedFix: 'Run mcad_cross_section at the interference Z-height, increase cavity/standoff clearance or widen port cutout, and re-verify.',
      });
    }
  }

  // MCAD_LINT_011: Enclosure outer envelope too small for PCB + walls
  if (dims && input.pcbEnvelopeMm) {
    const p = input.pcbEnvelopeMm;
    const minOuterX = p.widthMm + p.wallThicknessMm * 2;
    const minOuterY = p.heightMm + p.wallThicknessMm * 2;
    const minOuterZ = p.requiredInnerZMm + p.wallThicknessMm * 2;
    const [dx, dy, dz] = dims;
    const fitsXY = (dx >= minOuterX - 0.05 && dy >= minOuterY - 0.05) || (dx >= minOuterY - 0.05 && dy >= minOuterX - 0.05);
    if (!fitsXY || dz < minOuterZ - 0.05) {
      diagnostics.push({
        ruleId: 'MCAD_LINT_011_ENVELOPE_TOO_TIGHT_FOR_PCB',
        severity: 'error',
        stage: 'dfm',
        title: 'Enclosure Outer Envelope Too Small for PCB + Wall Thickness',
        message: `Enclosure ${dx.toFixed(1)}x${dy.toFixed(1)}x${dz.toFixed(1)}mm cannot house PCB + ${p.wallThicknessMm}mm walls (needs >= ${minOuterX.toFixed(1)}x${minOuterY.toFixed(1)}x${minOuterZ.toFixed(1)}mm).`,
        suggestedFix: `Expand inner cavity to >= ${(p.widthMm + 0.8).toFixed(1)}x${(p.heightMm + 0.8).toFixed(1)}x${p.requiredInnerZMm.toFixed(1)}mm.`,
      });
    }
    if (p.expectsMountingHoles && (input.cylindricalHoleCount ?? 0) === 0) {
      diagnostics.push({
        ruleId: 'MCAD_LINT_012_MISSING_MOUNTING_FEATURES',
        severity: 'warning',
        stage: 'dfm',
        title: 'No Standoff / Mounting Screw Holes Detected',
        message: 'PCB defines mounting holes, but mcad_find_features detected 0 cylindrical mounting bores.',
        suggestedFix: 'Add PCB standoffs with M2/M2.5/M3 screw pilot bores or brass heat-set insert pockets aligned to PCB mounting_holes.',
      });
    }
  }

  return buildReport(diagnostics);
}

function buildReport(diagnostics: McadLintDiagnostic[]): McadLintReport {
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const suggestionCount = diagnostics.filter((d) => d.severity === 'suggestion').length;
  const scoreOutOf100 = Math.max(0, 100 - errorCount * 20 - warningCount * 6 - suggestionCount * 2);
  return {
    passed: errorCount === 0,
    errorCount,
    warningCount,
    suggestionCount,
    scoreOutOf100,
    diagnostics,
  };
}
