/**
 * Collaborative Stage-Gated MCAD Harness Middleware (v3.0).
 *
 * Wraps every `mcad_*` tool response inside `mcpDispatcher.ts` with a compact,
 * deterministic `_harness` state directive that enforces:
 *   1. Modular Project Workflow (L1 summary -> targeted L2 edit -> incremental build)
 *   2. Real 5-stage gate evaluation (`mcadStageGatekeeper.ts`)
 *   3. Collaborative user checkpoints (NEVER runaway-autonomous across major milestones)
 *   4. Bounded DRC repair loop (max 4 iterations + stagnation guard)
 */
import { evaluateFullMcadPipeline, type McadStageEvidence } from './mcadStageGatekeeper';
import type { McadManufacturingProcess, McadVisualViewAngle } from './mcadStages';

export type LiveMcadPhase =
  | 'PROJECT_AND_PCB'
  | 'AWAIT_SPEC_CONFIRM'
  | 'PLAN_ARCHITECTURE'
  | 'AWAIT_PLAN_CONFIRM'
  | 'BUILD'
  | 'DRC_FIX'
  | 'VISUAL_AUDIT'
  | 'AWAIT_VISUAL_REVIEW'
  | 'EXPORT'
  | 'DONE';

export interface LiveMcadHarnessSnapshot {
  phase: LiveMcadPhase;
  project_dir: string | null;
  iteration: number;
  max_iterations: number;
  drc_score: number | null;
  drc_errors: number;
  drc_warnings: number;
  collisions: number;
  readiness_score: number;
  stagnated: boolean;
  awaiting_user_approval: boolean;
  visual_views_audited: string[];
  next_tool: string | null;
  next_instruction: string;
}

interface InternalHarnessSession {
  phase: LiveMcadPhase;
  projectDir: string | null;
  iteration: number;
  maxIterations: number;
  pcbPath: string | null;
  pcbExtracted: boolean;
  boardW: number;
  boardH: number;
  expectedHoles: number;
  expectedPorts: number;
  process: McadManufacturingProcess;
  planReady: boolean;
  modelPath: string | null;
  volumeMm3: number;
  isWatertight: boolean | undefined;
  lastDrcScore: number | null;
  drcErrors: number;
  drcWarnings: number;
  collisionCount: number;
  stagnationCount: number;
  topFixRecipe: string | null;
  awaitingUserApproval: boolean;
  visualViewsAudited: Set<string>;
  exportedFormats: Set<string>;
}

function createFreshSession(): InternalHarnessSession {
  return {
    phase: 'PROJECT_AND_PCB',
    projectDir: null,
    iteration: 0,
    maxIterations: 4,
    pcbPath: null,
    pcbExtracted: false,
    boardW: 0,
    boardH: 0,
    expectedHoles: 0,
    expectedPorts: 0,
    process: 'fdm_3d_print',
    planReady: false,
    modelPath: null,
    volumeMm3: 0,
    isWatertight: undefined,
    lastDrcScore: null,
    drcErrors: 0,
    drcWarnings: 0,
    collisionCount: 0,
    stagnationCount: 0,
    topFixRecipe: null,
    awaitingUserApproval: false,
    visualViewsAudited: new Set<string>(),
    exportedFormats: new Set<string>(),
  };
}

let activeSession: InternalHarnessSession = createFreshSession();

export function resetMcadHarnessSession(): void {
  activeSession = createFreshSession();
}

function computeReadiness(s: InternalHarnessSession): number {
  const ev: McadStageEvidence = {
    pcbDatumsExtracted: s.pcbExtracted || s.planReady,
    manufacturingProcess: s.process,
    boardWidthMm: s.boardW || (s.planReady ? 1 : 0),
    boardHeightMm: s.boardH || (s.planReady ? 1 : 0),
    expectedMountingHoles: s.expectedHoles,
    expectedPortCutouts: s.expectedPorts,
    solidBuilt: Boolean(s.modelPath),
    volumeMm3: s.volumeMm3,
    isWatertight: s.isWatertight,
    clearanceChecked: s.lastDrcScore !== null,
    hasCollision: s.drcErrors > 0,
    crossSectionSvgVerified: s.visualViewsAudited.has('section_xz') || s.visualViewsAudited.has('pcb_split_cutaway'),
    inspectedViews: Array.from(s.visualViewsAudited) as McadVisualViewAngle[],
    unresolvedVisualDefects: 0,
    exportedFormats: Array.from(s.exportedFormats),
  };
  return evaluateFullMcadPipeline(ev).readinessScore;
}

export function getMcadHarnessSnapshot(): LiveMcadHarnessSnapshot {
  const s = activeSession;
  const stagnated = s.stagnationCount >= 2;
  let nextTool: string | null = null;
  let nextInstruction = '';

  switch (s.phase) {
    case 'PROJECT_AND_PCB':
      nextTool = s.projectDir ? 'mcad_pcb_datums' : 'mcad_project';
      nextInstruction = s.projectDir
        ? 'If designing around a PCB, extract real datums via mcad_pcb_datums(project_dir); for standalone mechanical products, define modular components via mcad_project(upsert_component) or mcad_plan_enclosure.'
        : 'Create or open a modular 3D project via mcad_project(action="create"|"open"|"list") for any size PCB enclosure or mechanical assembly.';
      break;
    case 'AWAIT_SPEC_CONFIRM':
      nextTool = 'mcad_plan_enclosure';
      nextInstruction =
        'PCB datums captured. Summarize board dimensions, mounting holes, connectors, and any extra system parts (battery/display/sensors) for the user, or proceed to mcad_plan_enclosure(project_dir) once confirmed.';
      break;
    case 'PLAN_ARCHITECTURE':
      nextTool = 'mcad_plan_enclosure';
      nextInstruction =
        'Scaffold modular components (base, cover, mounting_posts, connector_panel, brackets) via mcad_plan_enclosure(project_dir).';
      break;
    case 'AWAIT_PLAN_CONFIRM':
      nextTool = 'mcad_build_and_verify';
      nextInstruction =
        'COLLABORATIVE CHECKPOINT: Present the modular component tree, envelope dimensions, mounting strategy, and ports to the user. Wait for confirmation or requested adjustments before running mcad_build_and_verify (unless user already authorized full build).';
      break;
    case 'BUILD':
      nextTool = 'mcad_build_and_verify';
      nextInstruction =
        'Run incremental build & mechanical/PCB-fit DRC via mcad_build_and_verify(project_dir) — only modified/dirty components will rebuild.';
      break;
    case 'DRC_FIX':
      if (stagnated || s.iteration >= s.maxIterations) {
        nextTool = 'mcad_capture_views';
        nextInstruction =
          'DRC iteration cap reached. Capture multi-angle views via mcad_capture_views and review remaining DRC blockers with the user.';
      } else {
        nextTool = 'mcad_project';
        nextInstruction = s.topFixRecipe
          ? `Apply fix directly via edit_file on ${s.projectDir ? s.projectDir + '/components/<id>.py' : 'the affected component .py'} (or param_overrides in mcad_build_and_verify): ${s.topFixRecipe}, then re-run mcad_build_and_verify.`
          : 'Use edit_file directly on the affected component .py file (or param_overrides) without regenerating unaffected parts, then re-run mcad_build_and_verify.';
      }
      break;
    case 'VISUAL_AUDIT':
      nextTool = 'mcad_capture_views';
      nextInstruction =
        'DRC passed. Run visual verification via mcad_capture_views(views=["iso_front","iso_rear","top","xray","section_xz"]) plus a lid-off check (hide_parts=["Top_Lid"]) to verify PCB seating & port cutouts.';
      break;
    case 'AWAIT_VISUAL_REVIEW':
      nextTool = 'mcad_export';
      nextInstruction =
        'COLLABORATIVE CHECKPOINT: Report measured dimensions, mass, DRC score, and visual audit findings to the user. Ask if they want targeted adjustments (e.g. height, ports, brackets) or final verified mcad_export (STEP/3MF/STL/GLB).';
      break;
    case 'EXPORT':
      nextTool = 'mcad_export';
      nextInstruction = 'Export all requested manufacturing files in 1 call via mcad_export(project_dir, formats=["step","3mf","stl","glb"]) (auto-verifies every format).';
      break;
    case 'DONE':
      nextTool = null;
      nextInstruction =
        'Design verified (modular build + DRC + visual inspection + verified export). Present concise engineering summary to the user.';
      break;
  }

  return {
    phase: s.phase,
    project_dir: s.projectDir,
    iteration: s.iteration,
    max_iterations: s.maxIterations,
    drc_score: s.lastDrcScore,
    drc_errors: s.drcErrors,
    drc_warnings: s.drcWarnings,
    collisions: s.collisionCount,
    readiness_score: computeReadiness(s),
    stagnated,
    awaiting_user_approval: s.awaitingUserApproval,
    visual_views_audited: Array.from(s.visualViewsAudited),
    next_tool: nextTool,
    next_instruction: nextInstruction,
  };
}

function updateSessionFromToolResult(
  cleanTool: string,
  args: Record<string, any> | undefined,
  parsed: Record<string, any>
): void {
  const s = activeSession;
  if (parsed.status === 'error') return;

  const pdir = parsed.project_dir || parsed.linked_project_dir || args?.project_dir;
  if (pdir && typeof pdir === 'string') {
    if (s.projectDir && s.projectDir !== pdir) {
      activeSession = createFreshSession();
    }
    activeSession.projectDir = pdir;
  }
  const cur = activeSession;

  if (cleanTool === 'mcad_project') {
    const action = String(args?.action || '').toLowerCase();
    if (action === 'create' || action === 'open' || action === 'summary') {
      const comps = Array.isArray(parsed.components) ? parsed.components : [];
      if (parsed.pcb_summary?.board_mm) {
        cur.pcbExtracted = true;
        cur.boardW = Number(parsed.pcb_summary.board_mm[0] || 0);
        cur.boardH = Number(parsed.pcb_summary.board_mm[1] || 0);
      }
      cur.planReady = comps.length > 0;
      cur.awaitingUserApproval = Boolean(parsed.stage_state?.awaiting_user_approval);
      if (comps.length > 0 && parsed.assembly?.step_path) {
        cur.modelPath = parsed.assembly.step_path;
        cur.phase = 'BUILD';
      } else if (comps.length > 0) {
        cur.phase = cur.awaitingUserApproval ? 'AWAIT_PLAN_CONFIRM' : 'BUILD';
      } else {
        cur.phase = cur.pcbExtracted ? 'PLAN_ARCHITECTURE' : 'PROJECT_AND_PCB';
      }
    } else if (action === 'upsert_component' || action === 'upsert_components' || action === 'set_parameters' || action === 'set_params' || action === 'restore') {
      cur.planReady = true;
      cur.awaitingUserApproval = false;
      cur.phase = 'BUILD';
    } else if (action === 'advance_stage') {
      cur.awaitingUserApproval = Boolean(parsed.stage_state?.awaiting_user_approval);
      if (!cur.awaitingUserApproval && cur.phase === 'AWAIT_PLAN_CONFIRM') cur.phase = 'BUILD';
      if (!cur.awaitingUserApproval && cur.phase === 'AWAIT_VISUAL_REVIEW') cur.phase = 'EXPORT';
    }
    return;
  }

  if (cleanTool === 'mcad_pcb_datums') {
    cur.pcbPath = String(parsed.pcb_path || args?.pcb_path || cur.pcbPath || '');
    cur.pcbExtracted = true;
    cur.boardW = Number(parsed.board?.width_mm || 0);
    cur.boardH = Number(parsed.board?.height_mm || 0);
    cur.expectedHoles = Array.isArray(parsed.mounting_holes) ? parsed.mounting_holes.length : 0;
    cur.expectedPorts = Array.isArray(parsed.port_cutouts) ? parsed.port_cutouts.length : 0;
    cur.phase = 'AWAIT_SPEC_CONFIRM';
    return;
  }

  if (cleanTool === 'mcad_plan_enclosure') {
    cur.planReady = true;
    cur.awaitingUserApproval = parsed.mode === 'modular_project_scaffold';
    cur.phase = cur.awaitingUserApproval ? 'AWAIT_PLAN_CONFIRM' : 'BUILD';
    return;
  }

  if (cleanTool === 'mcad_build_and_verify' || cleanTool === 'mcad_build' || cleanTool === 'mcad_drc_check') {
    if (cleanTool !== 'mcad_drc_check') {
      cur.iteration += 1;
    }
    cur.awaitingUserApproval = false;
    const modelPath = parsed.step_path || parsed.model_path || args?.model_path;
    if (modelPath) cur.modelPath = String(modelPath);
    if (typeof parsed.volume_mm3 === 'number') cur.volumeMm3 = parsed.volume_mm3;

    const drc = parsed.drc && typeof parsed.drc === 'object' ? parsed.drc : (cleanTool === 'mcad_drc_check' ? parsed : null);
    if (drc) {
      const score = typeof drc.score_out_of_100 === 'number'
        ? drc.score_out_of_100
        : typeof drc.score === 'number'
        ? drc.score
        : null;
      const errors = Array.isArray(drc.errors)
        ? drc.errors.length
        : typeof drc.error_count === 'number'
        ? drc.error_count
        : 0;
      const warnings = Array.isArray(drc.warnings)
        ? drc.warnings.length
        : typeof drc.warning_count === 'number'
        ? drc.warning_count
        : 0;
      if (typeof drc.is_watertight === 'boolean') cur.isWatertight = drc.is_watertight;

      if (score !== null && cur.lastDrcScore !== null && score <= cur.lastDrcScore && errors >= cur.drcErrors && errors > 0) {
        cur.stagnationCount += 1;
      } else if (score !== null && (cur.lastDrcScore === null || score > cur.lastDrcScore || errors < cur.drcErrors)) {
        cur.stagnationCount = 0;
      }

      cur.lastDrcScore = score;
      cur.drcErrors = errors;
      cur.drcWarnings = warnings;
      cur.collisionCount = Array.isArray(parsed.collisions) ? parsed.collisions.length : 0;
      const firstErr = Array.isArray(drc.errors) && drc.errors.length > 0 ? drc.errors[0] : null;
      cur.topFixRecipe = firstErr?.fix_recipe || firstErr?.message || null;
      cur.phase = errors > 0 ? 'DRC_FIX' : 'VISUAL_AUDIT';
    } else if (cleanTool === 'mcad_build') {
      cur.phase = 'VISUAL_AUDIT';
    }
    return;
  }

  if (cleanTool === 'mcad_capture_views') {
    const views = Array.isArray(parsed.views) ? parsed.views : [];
    for (const v of views) {
      if (v && typeof v.preset === 'string') cur.visualViewsAudited.add(v.preset);
    }
    if (cur.visualViewsAudited.size > 0 && cur.drcErrors === 0) {
      cur.awaitingUserApproval = true;
      cur.phase = 'AWAIT_VISUAL_REVIEW';
    }
    return;
  }

  if (cleanTool === 'mcad_inspect' && Array.isArray(parsed.pairwise_clearances)) {
    cur.collisionCount = parsed.pairwise_clearances.filter((c: any) => c?.has_collision).length;
    if (cur.collisionCount > 0) {
      cur.drcErrors = Math.max(cur.drcErrors, cur.collisionCount);
      cur.phase = 'DRC_FIX';
    }
    return;
  }

  if (cleanTool === 'mcad_export') {
    if (Array.isArray(parsed.exports)) {
      for (const item of parsed.exports) {
        const f = String(item?.format || '').toLowerCase();
        if (f) cur.exportedFormats.add(f);
      }
      if (cur.drcErrors === 0 && parsed.all_verified !== false) {
        cur.awaitingUserApproval = false;
        cur.phase = 'DONE';
      }
      return;
    }
    const fmt = String(parsed.format || args?.format || '').toLowerCase();
    if (fmt) cur.exportedFormats.add(fmt);
    if (cur.drcErrors === 0 && parsed.export_verification?.verified !== false) {
      cur.awaitingUserApproval = false;
      cur.phase = 'DONE';
    }
  }
}

export function annotateMcadToolResultWithHarness(
  toolName: string,
  args: Record<string, any> | undefined,
  rawResult: string
): string {
  const cleanTool = String(toolName || '')
    .trim()
    .replace(/^mcp:(?:arc-mcad|mcad):/, '')
    .replace(/^arc-mcad:/, '');
  if (!cleanTool.startsWith('mcad_')) return rawResult;

  const trimmed = typeof rawResult === 'string' ? rawResult.trim() : '';
  if (!trimmed.startsWith('{')) return rawResult;

  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return rawResult;
    updateSessionFromToolResult(cleanTool, args, parsed);
    parsed._harness = getMcadHarnessSnapshot();
    return JSON.stringify(parsed, null, 2);
  } catch {
    return rawResult;
  }
}
