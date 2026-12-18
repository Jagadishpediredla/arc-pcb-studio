/**
 * Deterministic Stage Gatekeeper for the 5-Stage Production MCAD Lifecycle.
 * Enforces mechanical datum lock, pre/post-build lint, 0-collision clearance,
 * 2D SVG cutaway verification, multi-angle visual critique, and STEP/STL/GLB export.
 */

import {
  MCAD_STAGES,
  MCAD_STAGE_ORDER,
  getNextMcadStage,
  type McadManufacturingProcess,
  type McadStageId,
  type McadVisualViewAngle,
} from './mcadStages';

export interface McadStageEvidence {
  // Stage 1
  pcbDatumsExtracted?: boolean;
  manufacturingProcess?: McadManufacturingProcess;
  boardWidthMm?: number;
  boardHeightMm?: number;
  expectedMountingHoles?: number;
  expectedPortCutouts?: number;

  // Stage 2
  preBuildLintErrors?: number;
  solidBuilt?: boolean;
  volumeMm3?: number;
  isWatertight?: boolean;

  // Stage 3
  detectedMountingHoles?: number;
  verifiedPortCutouts?: number;

  // Stage 4
  clearanceChecked?: boolean;
  hasCollision?: boolean;
  interferenceVolumeMm3?: number;
  minClearanceMm?: number;
  requiredClearanceMm?: number;
  crossSectionSvgVerified?: boolean;
  postBuildLintErrors?: number;

  // Stage 5
  inspectedViews?: McadVisualViewAngle[];
  unresolvedVisualDefects?: number;
  exportedFormats?: string[];
}

export interface McadStageGateResult {
  stageId: McadStageId;
  allowed: boolean;
  blockingFailures: string[];
  warnings: string[];
  backPropagateToStage: McadStageId | null;
  nextStage: McadStageId | null;
  nextRecommendedAction: string;
}

export interface McadPipelineReadinessReport {
  productionReady: boolean;
  completedStages: McadStageId[];
  currentBlockedStage: McadStageId | null;
  readinessScore: number;
  stageResults: McadStageGateResult[];
}

export function evaluateMcadStageGate(
  stageId: McadStageId,
  ev: McadStageEvidence
): McadStageGateResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const def = MCAD_STAGES[stageId];

  if (stageId === 'mcad_stage_1_spec_datums') {
    if (!ev.pcbDatumsExtracted) {
      failures.push('Mechanical datums not extracted — run mcad_pcb_datums (or lock explicit envelope dimensions).');
    }
    if (!ev.manufacturingProcess) {
      failures.push('Manufacturing process not selected (fdm_3d_print | sla_resin | cnc_aluminum | injection_mold).');
    }
    if ((ev.boardWidthMm ?? 0) <= 0 || (ev.boardHeightMm ?? 0) <= 0) {
      failures.push('Board/envelope X and Y dimensions must be > 0 mm.');
    }
  } else if (stageId === 'mcad_stage_2_shell_architecture') {
    if ((ev.preBuildLintErrors ?? 0) > 0) {
      failures.push(`Pre-build static linter reported ${ev.preBuildLintErrors} error(s). Fix before building.`);
    }
    if (!ev.solidBuilt || (ev.volumeMm3 ?? 0) <= 0.1) {
      failures.push('Primary shell/clamshell has not been compiled with positive solid volume.');
    }
    if (ev.isWatertight === false) {
      failures.push('Built 3D mesh is not watertight/manifold.');
    }
  } else if (stageId === 'mcad_stage_3_features_cutouts') {
    const expHoles = ev.expectedMountingHoles ?? 0;
    const detHoles = ev.detectedMountingHoles ?? 0;
    if (expHoles > 0 && detHoles < expHoles) {
      failures.push(`Mounting boss mismatch: detected ${detHoles} cylindrical bores, expected >= ${expHoles} from PCB datums.`);
    }
    const expPorts = ev.expectedPortCutouts ?? 0;
    const verPorts = ev.verifiedPortCutouts ?? 0;
    if (expPorts > 0 && verPorts < expPorts) {
      failures.push(`Perimeter port cutouts incomplete: verified ${verPorts}/${expPorts} PCB connectors.`);
    }
  } else if (stageId === 'mcad_stage_4_fit_dfm_audit') {
    if (!ev.clearanceChecked) {
      failures.push('3D clearance audit has not been executed — run mcad_clearance.');
    } else if (ev.hasCollision || (ev.interferenceVolumeMm3 ?? 0) > 0.001) {
      failures.push(`3D interference detected (${(ev.interferenceVolumeMm3 ?? 0).toFixed(3)} mm³). Resolve collision before export.`);
    } else if (
      ev.requiredClearanceMm !== undefined &&
      ev.minClearanceMm !== undefined &&
      ev.minClearanceMm < ev.requiredClearanceMm
    ) {
      failures.push(`Min clearance ${ev.minClearanceMm.toFixed(2)}mm < required ${ev.requiredClearanceMm.toFixed(2)}mm.`);
    }
    if (!ev.crossSectionSvgVerified) {
      failures.push('2D dimensioned SVG cross-section has not been generated/inspected — run mcad_cross_section.');
    }
    if ((ev.postBuildLintErrors ?? 0) > 0) {
      failures.push(`Post-build 3D DFM linter reported ${ev.postBuildLintErrors} error(s).`);
    }
  } else if (stageId === 'mcad_stage_5_visual_export') {
    const views = Array.from(new Set(ev.inspectedViews ?? []));
    const hasSectionView = views.some((v) => v === 'section_xz' || v === 'section_yz');
    if (views.length < 3 || !hasSectionView) {
      failures.push(
        `Visual critique loop incomplete: inspected ${views.length} view(s) (need >= 3 distinct views including section_xz or section_yz).`
      );
    }
    if ((ev.unresolvedVisualDefects ?? 0) > 0) {
      failures.push(`${ev.unresolvedVisualDefects} visual defect(s) remain open; repair geometry and re-inspect.`);
    }
    const fmts = new Set((ev.exportedFormats ?? []).map((f) => f.toLowerCase().replace(/^\./, '')));
    const required = ['step', 'stl', 'glb'];
    const missing = required.filter((r) => !fmts.has(r));
    if (missing.length > 0) {
      failures.push(`Missing required production export format(s): ${missing.join(', ')}.`);
    }
  }

  const allowed = failures.length === 0;
  const nextStage = allowed ? getNextMcadStage(stageId) : null;
  const backProp = allowed ? null : def.onFailureBackPropagateTo;
  const nextAction = allowed
    ? nextStage
      ? `Advance to ${MCAD_STAGES[nextStage].title}`
      : 'Production MCAD assembly verified and ready for manufacturing release.'
    : `Fix ${failures.length} blocking gate issue(s) (back-propagate to ${backProp}): ${failures[0]}`;

  return {
    stageId,
    allowed,
    blockingFailures: failures,
    warnings,
    backPropagateToStage: backProp,
    nextStage,
    nextRecommendedAction: nextAction,
  };
}

export function evaluateFullMcadPipeline(ev: McadStageEvidence): McadPipelineReadinessReport {
  const stageResults: McadStageGateResult[] = [];
  const completedStages: McadStageId[] = [];
  let currentBlockedStage: McadStageId | null = null;

  for (const stageId of MCAD_STAGE_ORDER) {
    const res = evaluateMcadStageGate(stageId, ev);
    stageResults.push(res);
    if (res.allowed && currentBlockedStage === null) {
      completedStages.push(stageId);
    } else if (!res.allowed && currentBlockedStage === null) {
      currentBlockedStage = stageId;
    }
  }

  const readinessScore = Math.round((completedStages.length / MCAD_STAGE_ORDER.length) * 100);
  return {
    productionReady: completedStages.length === MCAD_STAGE_ORDER.length,
    completedStages,
    currentBlockedStage,
    readinessScore,
    stageResults,
  };
}
