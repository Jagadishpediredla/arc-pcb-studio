/**
 * Extended Production MCAD Agent Tools (`arc-mcad` v3.0 — Modular Architecture)
 *
 * - mcad_project: consolidated project/component/checkpoint/diff/stage manager (L1/L2/L3 context)
 * - mcad_pcb_datums: extracts & optionally links exact KiCad PCB mechanical constraints
 * - mcad_plan_enclosure: scaffolds modular component tree (when project_dir set) or standalone script
 * - mcad_build_and_verify: isolated worker incremental modular build OR direct script build + DRC
 * - mcad_drc_check: mechanical, B-Rep, wall, overhang, fastener & PCB-fit DRC
 * - mcad_capture_views: auto-stages Product 3D viewport + multi-angle / lid-off / focus / xray PNG capture
 */
import { mcpClientManager } from '../../../mcp/mcpClientManager';
import { lintBuild123dScript, type McadProcessId } from './mcadLinter';
import {
  getMcadOutputDir,
  resolveExistingModelPath,
  setLastActiveMcadModelPath,
  validateMcadFilePath,
  validateMcadPythonScript,
} from './mcadScriptSecurity';
import {
  isMcadCaptureHandlerReady,
  MCAD_CAPTURE_READY_EVENT,
  requestMcadVisualCaptures,
  type McadCustomCaptureAngle,
} from '../../../../components/mcad/mcadCaptureBridge';

export const MCAD_DRC_UPDATED_EVENT = 'arc-mcad-drc-updated';
export const MCAD_PROJECT_UPDATED_EVENT = 'arc-mcad-project-updated';

async function callWarmArcMcad(toolName: string, args: Record<string, unknown>): Promise<string> {
  const res = await mcpClientManager.callTool('arc-mcad', toolName, args, {
    bypassInProcessRedirect: true,
  });
  const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content, null, 2);
  if (res.isError) {
    return text.startsWith('Error:') ? text : `Error: ${text || `arc-mcad/${toolName} failed.`}`;
  }
  return text || JSON.stringify({ status: 'success', tool: toolName });
}

function tryParseJson(raw: string): Record<string, any> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function emitDrcReport(drc: Record<string, any>, modelPath?: string): void {
  if (typeof window === 'undefined' || !drc) return;
  window.dispatchEvent(
    new CustomEvent(MCAD_DRC_UPDATED_EVENT, {
      detail: { drc, modelPath },
    })
  );
}

function emitProjectUpdated(payload: Record<string, any> | null): void {
  if (typeof window === 'undefined' || !payload) return;
  const projectDir = payload.project_dir || payload.summary?.project_dir;
  if (!projectDir) return;
  window.dispatchEvent(
    new CustomEvent(MCAD_PROJECT_UPDATED_EVENT, {
      detail: {
        projectDir,
        summary: payload.context_level === 1 ? payload : payload.summary || null,
      },
    })
  );
}

async function resolveActivePcbPath(requestedPath?: string): Promise<string | null> {
  const direct = String(requestedPath || '').trim();
  if (direct) return direct;
  try {
    const { useEcadStore } = await import('../../../../stores/ecadStore');
    const active = useEcadStore.getState().project?.pcb_path;
    if (active && typeof active === 'string' && active.trim()) {
      return active.trim();
    }
  } catch {}
  return null;
}

/**
 * Ensures the Product 3D (`mcad`) workspace tile is open and its Three.js capture handler is mounted.
 */
async function ensureMcadViewportMounted(waitMs = 3500): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (isMcadCaptureHandlerReady()) return true;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener(MCAD_CAPTURE_READY_EVENT, onReady);
      resolve(ok);
    };
    const onReady = () => {
      // Allow 2 animation frames for Three.js scene/model init after handler mounts
      setTimeout(() => finish(true), 250);
    };
    const timer = setTimeout(() => finish(isMcadCaptureHandlerReady()), waitMs);
    window.addEventListener(MCAD_CAPTURE_READY_EVENT, onReady);
    window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'mcad' } }));
  });
}

export async function handleMcadProject(args: any): Promise<string> {
  const action = String(args?.action || '').trim().toLowerCase();
  if (!action) {
    return 'Error: mcad_project requires `action` (create, open, list, summary, get_component, upsert_component, remove_component, set_parameters, link_pcb, checkpoint, restore, diff, advance_stage).';
  }
  const payload: Record<string, unknown> = { ...(args && typeof args === 'object' ? args : {}), action };

  if (action === 'upsert_component' && typeof payload.script === 'string' && payload.script.trim()) {
    const scriptGuard = validateMcadPythonScript(payload.script);
    if (!scriptGuard.safe) {
      return `Error: ${scriptGuard.error}`;
    }
  }
  if ((action === 'create' || action === 'link_pcb') && !payload.pcb_path) {
    const activePcb = await resolveActivePcbPath();
    if (activePcb && action === 'link_pcb') {
      payload.pcb_path = activePcb;
    }
  }

  const rawOut = await callWarmArcMcad('mcad_project', payload);
  const parsed = tryParseJson(rawOut);
  if (parsed && !rawOut.startsWith('Error:')) {
    if (action === 'delete' && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('arc-mcad-project-deleted', {
          detail: { project_dir: parsed.deleted_project_dir || payload.project_dir },
        })
      );
    } else {
      emitProjectUpdated(parsed);
    }
    const asm = parsed.assembly || parsed.summary?.assembly;
    const modelPath = asm?.glb_path || asm?.stl_path || asm?.step_path;
    if ((action === 'create' || action === 'open') && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'mcad', focus: true } }));
    }
    if ((action === 'open' || action === 'restore') && modelPath && typeof window !== 'undefined') {
      setLastActiveMcadModelPath(asm?.step_path || modelPath);
      window.dispatchEvent(
        new CustomEvent('arc-mcad-model-updated', {
          detail: { modelPath, stepPath: asm?.step_path, modelInfo: parsed },
        })
      );
    }
  }
  return rawOut;
}

export async function handleMcadPcbDatums(args: any): Promise<string> {
  const pcbPath = await resolveActivePcbPath(args?.pcb_path);
  if (!pcbPath) {
    return 'Error: No `.kicad_pcb` file specified and no active PCB project is open in Electronics. Provide `pcb_path` or open a KiCad project first.';
  }
  const pathCheck = validateMcadFilePath(pcbPath, false);
  if (!pathCheck.valid) {
    return `Error: Invalid pcb_path: ${pathCheck.error}`;
  }
  const rawOut = await callWarmArcMcad('mcad_pcb_datums', {
    pcb_path: pathCheck.normalized,
    ...(args?.project_dir ? { project_dir: String(args.project_dir) } : {}),
    wall_thickness_mm: Number.isFinite(Number(args?.wall_thickness_mm)) ? Number(args.wall_thickness_mm) : 2.0,
    pcb_clearance_mm: Number.isFinite(Number(args?.pcb_clearance_mm)) ? Number(args.pcb_clearance_mm) : 0.4,
  });
  const parsed = tryParseJson(rawOut);
  if (parsed?.linked_project_dir) {
    emitProjectUpdated({ project_dir: parsed.linked_project_dir });
  }
  return rawOut;
}

export async function handleMcadPlanEnclosure(args: any): Promise<string> {
  const payload: Record<string, unknown> = { ...(args && typeof args === 'object' ? args : {}) };
  if (!payload.pcb_datums && !payload.pcb_width_mm && !payload.pcb_length_mm) {
    const activePcb = await resolveActivePcbPath(args?.pcb_path);
    if (activePcb) {
      const datumsRaw = await handleMcadPcbDatums({
        pcb_path: activePcb,
        ...(payload.project_dir ? { project_dir: payload.project_dir } : {}),
      });
      const parsedDatums = tryParseJson(datumsRaw);
      if (parsedDatums && !datumsRaw.startsWith('Error:')) {
        payload.pcb_datums = parsedDatums;
      }
    }
  }
  const rawOut = await callWarmArcMcad('mcad_plan_enclosure', payload);
  const parsed = tryParseJson(rawOut);
  if (parsed && !rawOut.startsWith('Error:')) {
    emitProjectUpdated(parsed);
  }
  return rawOut;
}

export async function handleMcadBuildAndVerify(args: any): Promise<string> {
  const projectDir = String(args?.project_dir || '').trim();
  const processId = (
    ['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'].includes(String(args?.process || ''))
      ? String(args.process)
      : 'fdm_3d_print'
  ) as McadProcessId;

  let rawOut: string;

  if (projectDir) {
    // Mode A: Modular Incremental Project Build (isolated worker + cache + auto-checkpoint)
    rawOut = await callWarmArcMcad('mcad_build_and_verify', {
      project_dir: projectDir,
      ...(Array.isArray(args?.component_ids) ? { component_ids: args.component_ids } : {}),
      ...(args?.param_overrides && typeof args.param_overrides === 'object'
        ? { param_overrides: args.param_overrides }
        : {}),
      auto_checkpoint: args?.auto_checkpoint !== false,
      force_rebuild: Boolean(args?.force_rebuild),
      export_glb: args?.export_glb !== false,
      ...(Number.isFinite(Number(args?.timeout_s)) ? { timeout_s: Number(args.timeout_s) } : {}),
    });
  } else {
    // Mode B: Direct standalone build123d script
    const script = String(args?.script || '').trim();
    const scriptGuard = validateMcadPythonScript(script);
    if (!scriptGuard.safe) {
      return `Error: ${scriptGuard.error}`;
    }
    const preLint = lintBuild123dScript(script, processId);
    if (!preLint.passed) {
      return JSON.stringify(
        {
          status: 'lint_blocked',
          message: 'Pre-build MCAD static lint failed before OpenCASCADE execution. Apply fixes and retry mcad_build_and_verify.',
          lint: preLint,
        },
        null,
        2
      );
    }
    const name = String(args?.name || 'enclosure').replace(/[^a-zA-Z0-9_-]/g, '_') || 'enclosure';
    const dirRes = await getMcadOutputDir(args?.output_dir);
    if (!dirRes.ok || !dirRes.dir) {
      return `Error: ${dirRes.error || 'Invalid output directory.'}`;
    }
    rawOut = await callWarmArcMcad('mcad_build_and_verify', {
      name,
      script,
      output_dir: dirRes.dir,
      process: processId,
      material: String(args?.material || 'PLA'),
      ...(args?.pcb_step_path ? { pcb_step_path: String(args.pcb_step_path) } : {}),
      ...(args?.pcb_envelope_mm ? { pcb_envelope_mm: args.pcb_envelope_mm } : {}),
      ...(Number.isFinite(Number(args?.expected_holes)) ? { expected_holes: Number(args.expected_holes) } : {}),
      ...(Number.isFinite(Number(args?.min_clearance_mm)) ? { min_clearance_mm: Number(args.min_clearance_mm) } : {}),
      export_glb: args?.export_glb !== false,
    });
  }

  const parsed = tryParseJson(rawOut);
  if (parsed && !rawOut.startsWith('Error:')) {
    const activePath = parsed.step_path || parsed.stl_path;
    if (activePath) setLastActiveMcadModelPath(activePath);
    if (typeof window !== 'undefined' && (parsed.glb_path || parsed.stl_path || parsed.step_path)) {
      window.dispatchEvent(
        new CustomEvent('arc-mcad-model-updated', {
          detail: {
            modelPath: parsed.glb_path || parsed.stl_path || parsed.step_path,
            stepPath: parsed.step_path,
            modelInfo: parsed,
          },
        })
      );
    }
    if (parsed.drc) {
      emitDrcReport(parsed.drc, parsed.step_path || parsed.glb_path);
    }
    if (parsed.project_dir) {
      emitProjectUpdated(parsed);
    }
  }
  return rawOut;
}

export async function handleMcadDrcCheck(args: any): Promise<string> {
  const resolved = await resolveExistingModelPath(args?.model_path);
  if (!resolved.ok || !resolved.path) {
    return `Error: ${resolved.error}`;
  }
  const rawOut = await callWarmArcMcad('mcad_drc_check', {
    model_path: resolved.path,
    process: String(args?.process || 'fdm_3d_print'),
    material: String(args?.material || 'PLA'),
    ...(args?.pcb_step_path ? { pcb_step_path: String(args.pcb_step_path) } : {}),
    ...(args?.pcb_envelope_mm ? { pcb_envelope_mm: args.pcb_envelope_mm } : {}),
    ...(Number.isFinite(Number(args?.expected_holes)) ? { expected_holes: Number(args.expected_holes) } : {}),
    ...(Number.isFinite(Number(args?.min_clearance_mm)) ? { min_clearance_mm: Number(args.min_clearance_mm) } : {}),
  });
  const parsed = tryParseJson(rawOut);
  if (parsed && !rawOut.startsWith('Error:')) {
    emitDrcReport(parsed, resolved.path);
  }
  return rawOut;
}

export async function handleMcadCaptureViews(args: any): Promise<string> {
  if (typeof window === 'undefined') {
    return JSON.stringify(
      {
        status: 'unavailable',
        error: 'Product 3D Three.js viewport is not mounted in headless environment.',
      },
      null,
      2
    );
  }

  // Auto-open/stage Product 3D workspace tile if not currently mounted
  await ensureMcadViewportMounted(3500);

  const requested = Array.isArray(args?.views) && args.views.length > 0
    ? args.views.map((v: any) => String(v).trim()).filter(Boolean)
    : ['iso_front', 'iso_rear', 'xray', 'section_xz'];
  const widthPx = Math.min(1280, Math.max(320, Number(args?.width_px) || 960));
  const heightPx = Math.min(960, Math.max(240, Number(args?.height_px) || 640));
  const hideParts = Array.isArray(args?.hide_parts)
    ? args.hide_parts.map((p: any) => String(p).trim()).filter(Boolean)
    : undefined;
  const focusPart = args?.focus_part ? String(args.focus_part).trim() : undefined;
  const customAngles = Array.isArray(args?.custom_angles)
    ? (args.custom_angles as McadCustomCaptureAngle[])
    : undefined;

  const resp = await requestMcadVisualCaptures(window, requested, {
    widthPx,
    heightPx,
    timeoutMs: 9000,
    hideParts,
    focusPart,
    customAngles,
  });

  if (!resp.ok || resp.snapshots.length === 0) {
    return JSON.stringify(
      {
        status: 'error',
        error: resp.error || 'No 3D viewport snapshots were captured. Ensure a 3D model is loaded in Product 3D.',
        requested_views: requested,
      },
      null,
      2
    );
  }

  const imageItems = resp.snapshots.map((snap) => ({
    mimeType: 'image/png',
    dataUrl: snap.dataUrlPng,
    target: `product_3d:${snap.presetId}`,
    region: snap.presetId,
  }));

  const payload: Record<string, any> = {
    status: 'success',
    captured_count: resp.snapshots.length,
    views: resp.snapshots.map((s) => ({
      preset: s.presetId,
      width: s.width,
      height: s.height,
    })),
    ...(hideParts?.length ? { hidden_parts: hideParts } : {}),
    ...(focusPart ? { focused_part: focusPart } : {}),
    visual_inspection_checklist: [
      'Verify display bezel window and port cutouts open cleanly with zero floating debris.',
      'In X-Ray / Translucent / Lid-Off view, verify PCB standoffs/rails align cleanly inside cavity.',
      'In Section Cutaway view, verify uniform wall thickness, mating lip engagement, and Z-headroom.',
      'Verify outer corners, chamfers, ergonomics, and zero missing or inverted faces.',
    ],
  };

  if (imageItems.length > 1) {
    payload.__arc_tool_images__ = imageItems;
  } else if (imageItems.length === 1) {
    payload.__arc_tool_image__ = imageItems[0];
  }

  return JSON.stringify(payload, null, 2);
}
