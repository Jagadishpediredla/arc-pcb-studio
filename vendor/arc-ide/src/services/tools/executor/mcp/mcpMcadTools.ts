/**
 * mcpMcadTools — Official Inbuilt MCAD & Enclosure Studio MCP Tools
 *
 * Dispatches 100% authentic OpenCASCADE / build123d execution (ZERO mocks or stubs):
 * - mcad_build: compiles build123d Python script into solid geometry, returns dimensions, volume, bbox, and exports .step, .stl & .glb
 * - mcad_inspect: queries hierarchy, center of mass, surface area, face/edge counts, and volume
 * - mcad_clearance: calculates 3D distance and detects collision between parts (.step/.stp/.stl)
 * - mcad_cross_section: slices model along XY/XZ/YZ plane via OpenCASCADE sectioning, returns real contours/area/bbox
 * - mcad_measure: computes exact Euclidean distance & ΔX/ΔY/ΔZ in mm between 3D coordinates
 * - mcad_find_features: inspects cylindrical faces & internal cutouts in OpenCASCADE to report real holes, bosses & port cutouts
 * - mcad_export: exports CAD solids into verified .step, .stl, .glb, .dxf, .svg, or .obj files
 */

import {
  ALLOWED_MCAD_EXPORT_EXTS,
  encodeUtf8Base64,
  getMcadOutputDir,
  resolveExistingModelPath,
  runMcadPythonScript,
  setLastActiveMcadModelPath,
  validateMcadFilePath,
  validateMcadPythonScript,
} from './mcadScriptSecurity';
import {
  buildMcadBuildPython,
  buildMcadClearancePython,
  buildMcadExportPython,
  buildMcadFeaturesPython,
  buildMcadInspectPython,
  buildMcadSectionPython,
} from './mcadPythonScripts';
import { lintBuild123dScript, type McadProcessId } from './mcadLinter';
import { dispatchMcadWithWarmWorker, type McadWorkerTransport } from './mcadPersistentClient';
import { mcpClientManager } from '../../../mcp/mcpClientManager';
import {
  handleMcadBuildAndVerify,
  handleMcadCaptureViews,
  handleMcadDrcCheck,
  handleMcadProject,
  handleMcadPcbDatums,
  handleMcadPlanEnclosure,
} from './mcpMcadExtendedTools';

function hasTauriDesktopRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
  );
}

/**
 * Routes supported MCAD tools through the warm resident `arc-mcad` stdio worker
 * (keeping OpenCASCADE loaded in RAM for ~100-400ms responses instead of 3-6s cold Python starts),
 * transparently degrading to one-shot Python execution when outside Tauri or if worker is offline.
 */
async function invokeWithWarmWorker(
  toolName: string,
  warmArgs: Record<string, unknown>,
  fallback: () => Promise<string>
): Promise<string> {
  const transport: McadWorkerTransport = {
    isWarmServerAvailable: () => hasTauriDesktopRuntime(),
    callWarmTool: async (serverName, tName, tArgs) => {
      const res = await mcpClientManager.callTool(serverName, tName, tArgs, {
        bypassInProcessRedirect: true,
      });
      if (res.isError) {
        const msg = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
        // Only fall back on transport/startup failures; propagate genuine CAD build/validation errors
        if (
          msg.includes('could not be started') ||
          msg.includes('not configured') ||
          msg.includes('not running') ||
          msg.includes('No module named')
        ) {
          throw new Error(msg);
        }
        return msg.startsWith('Error:') ? msg : `Error: ${msg}`;
      }
      return typeof res.content === 'string' ? res.content : JSON.stringify(res.content, null, 2);
    },
    callSubprocessFallback: async () => await fallback(),
  };

  const meta = await dispatchMcadWithWarmWorker(toolName, warmArgs, transport);
  return meta.rawResponse;
}

function tryParseJsonObject(raw: string): Record<string, any> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function notifyModelUpdated(parsed: Record<string, any> | null): void {
  if (!parsed) return;
  const activeStepOrStl = parsed.step_path || parsed.stl_path;
  if (activeStepOrStl) {
    setLastActiveMcadModelPath(activeStepOrStl);
  }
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
}

export const MCAD_TOOL_NAMES = new Set([
  'mcad_project',
  'mcad_pcb_datums',
  'mcad_plan_enclosure',
  'mcad_build_and_verify',
  'mcad_drc_check',
  'mcad_capture_views',
  'mcad_build',
  'mcad_inspect',
  'mcad_clearance',
  'mcad_cross_section',
  'mcad_measure',
  'mcad_find_features',
  'mcad_export',
]);

export function canHandleMcpMcadTool(toolName: string): boolean {
  const clean = toolName
    .replace(/^mcp:(?:arc-mcad|mcad):/, '')
    .replace(/^mcp__(?:arc_mcad|mcad)__/, '');
  return MCAD_TOOL_NAMES.has(clean);
}

/**
 * Dispatches authentic execution of all mcad_* tools using build123d / OpenCASCADE.
 */
export async function handleMcpMcadTool(toolName: string, args: any = {}): Promise<string> {
  const cleanTool = toolName
    .replace(/^mcp:(?:arc-mcad|mcad):/, '')
    .replace(/^mcp__(?:arc_mcad|mcad)__/, '');

  switch (cleanTool) {
    case 'mcad_project':
      return handleMcadProject(args);
    case 'mcad_pcb_datums':
      return await handleMcadPcbDatums(args);
    case 'mcad_plan_enclosure':
      return await handleMcadPlanEnclosure(args);
    case 'mcad_build_and_verify':
      return await handleMcadBuildAndVerify(args);
    case 'mcad_drc_check':
      return await handleMcadDrcCheck(args);
    case 'mcad_capture_views':
      return await handleMcadCaptureViews(args);
    case 'mcad_build':
      return await handleMcadBuild(args);
    case 'mcad_inspect':
      return await handleMcadInspect(args);
    case 'mcad_clearance':
      return await handleMcadClearance(args);
    case 'mcad_cross_section':
      return await handleMcadCrossSection(args);
    case 'mcad_measure':
      return await handleMcadMeasure(args);
    case 'mcad_find_features':
      return await handleMcadFindFeatures(args);
    case 'mcad_export':
      return await handleMcadExport(args);
    default:
      return `Error: Unknown MCAD tool '${cleanTool}'.`;
  }
}

async function handleMcadBuild(args: any): Promise<string> {
  const script = String(args?.script || '').trim();
  const scriptGuard = validateMcadPythonScript(script);
  if (!scriptGuard.safe) {
    return `Error: ${scriptGuard.error}`;
  }
  const processId = (['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'].includes(String(args?.process || ''))
    ? String(args.process)
    : 'fdm_3d_print') as McadProcessId;
  const preLint = lintBuild123dScript(script, processId);
  if (!preLint.passed) {
    return JSON.stringify({
      status: 'lint_blocked',
      message: 'Pre-build MCAD static lint failed before OpenCASCADE execution. Fix errors and retry mcad_build.',
      lint: preLint,
    }, null, 2);
  }

  const name = String(args?.name || 'assembly').replace(/[^a-zA-Z0-9_-]/g, '_') || 'assembly';
  const dirRes = await getMcadOutputDir(args?.output_dir);
  if (!dirRes.ok || !dirRes.dir) {
    return `Error: ${dirRes.error || 'Invalid output directory.'}`;
  }

  const outDir = dirRes.dir;
  const cfgB64 = encodeUtf8Base64(
    JSON.stringify({
      name,
      script,
      stepPath: `${outDir}/${name}.step`,
      stlPath: `${outDir}/${name}.stl`,
      glbPath: `${outDir}/${name}.glb`,
      exportGlb: args?.export_glb !== false,
      units: args?.units === 'in' ? 'in' : 'mm',
    })
  );

  const out = await invokeWithWarmWorker(
    'mcad_build',
    {
      name,
      script,
      output_dir: outDir,
      export_glb: args?.export_glb !== false,
      units: args?.units === 'in' ? 'in' : 'mm',
    },
    async () => {
      const res = await runMcadPythonScript(buildMcadBuildPython(cfgB64), `build_${name}`);
      if (!res.success || !res.json) {
        return `Error: MCAD build failed:\n${res.error || res.rawOutput}`;
      }
      return JSON.stringify(res.json, null, 2);
    }
  );

  notifyModelUpdated(tryParseJsonObject(out));
  return out;
}

async function handleMcadInspect(args: any): Promise<string> {
  const resolved = await resolveExistingModelPath(args?.model_path);
  if (!resolved.ok || !resolved.path) {
    return `Error: ${resolved.error}`;
  }

  const partName = args?.part_name ? String(args.part_name).trim() : null;
  const cfgB64 = encodeUtf8Base64(JSON.stringify({ path: resolved.path, partName }));
  return await invokeWithWarmWorker(
    'mcad_inspect',
    { model_path: resolved.path, ...(partName ? { part_name: partName } : {}) },
    async () => {
      const res = await runMcadPythonScript(buildMcadInspectPython(cfgB64), 'inspect');
      if (!res.success) return `Error: ${res.error || res.rawOutput}`;
      return JSON.stringify(res.json, null, 2);
    }
  );
}

async function handleMcadClearance(args: any): Promise<string> {
  const p1Check = validateMcadFilePath(args?.part1 || '', false);
  const p2Check = validateMcadFilePath(args?.part2 || '', false);
  if (!p1Check.valid) return `Error: Invalid part1: ${p1Check.error}`;
  if (!p2Check.valid) return `Error: Invalid part2: ${p2Check.error}`;

  const minClearance = Number.isFinite(Number(args?.min_clearance_mm))
    ? Number(args.min_clearance_mm)
    : 1.5;

  const cfgB64 = encodeUtf8Base64(
    JSON.stringify({ part1: p1Check.normalized, part2: p2Check.normalized, minClearance })
  );

  return await invokeWithWarmWorker(
    'mcad_clearance',
    { part1: p1Check.normalized, part2: p2Check.normalized, min_clearance_mm: minClearance },
    async () => {
      const res = await runMcadPythonScript(buildMcadClearancePython(cfgB64), 'clearance');
      if (!res.success) return `Error: ${res.error || res.rawOutput}`;
      return JSON.stringify(res.json, null, 2);
    }
  );
}

async function handleMcadCrossSection(args: any): Promise<string> {
  const plane = String(args?.plane || 'XY').toUpperCase();
  if (!['XY', 'XZ', 'YZ'].includes(plane)) {
    return `Error: Invalid cutting plane '${plane}'. Must be 'XY', 'XZ', or 'YZ'.`;
  }
  const offset = Number(args?.offset_mm ?? 0);
  if (!Number.isFinite(offset)) {
    return 'Error: `offset_mm` must be a finite number.';
  }

  const resolved = await resolveExistingModelPath(args?.model_path);
  if (!resolved.ok || !resolved.path) {
    return `Error: ${resolved.error}`;
  }

  const dirRes = await getMcadOutputDir();
  const baseName = resolved.path.split('/').pop()?.replace(/\.[^.]+$/, '') || 'model';
  const sectionSvgPath = dirRes.ok && dirRes.dir
    ? `${dirRes.dir}/${baseName}_section_${plane}_${offset}.svg`
    : null;

  const cfgB64 = encodeUtf8Base64(
    JSON.stringify({ path: resolved.path, plane, offset, sectionSvgPath })
  );

  const out = await invokeWithWarmWorker(
    'mcad_cross_section',
    { model_path: resolved.path, plane, offset_mm: offset },
    async () => {
      const res = await runMcadPythonScript(buildMcadSectionPython(cfgB64), 'cross_section');
      if (!res.success || !res.json) {
        return `Error: ${res.error || res.rawOutput}`;
      }
      return JSON.stringify(res.json, null, 2);
    }
  );

  if (!out.startsWith('Error:') && typeof window !== 'undefined') {
    const axis = plane === 'XY' ? 'z' : plane === 'XZ' ? 'y' : 'x';
    window.dispatchEvent(
      new CustomEvent('arc-mcad-cross-section', {
        detail: { axis, offsetMm: offset },
      })
    );
  }

  return out;
}

async function handleMcadMeasure(args: any): Promise<string> {
  if (args?.part1 && args?.part2) {
    return handleMcadClearance(args);
  }
  const srcA = Array.isArray(args?.point_a) ? args.point_a : Array.isArray(args?.p1) ? args.p1 : null;
  const srcB = Array.isArray(args?.point_b) ? args.point_b : Array.isArray(args?.p2) ? args.p2 : null;
  if (!srcA || !srcB) {
    if (args?.model_path) {
      return handleMcadInspect({ model_path: args.model_path });
    }
    return 'Error: mcad_measure requires point_a & point_b, or part1 & part2, or model_path.';
  }
  const pA = [Number(srcA[0] ?? 0), Number(srcA[1] ?? 0), Number(srcA[2] ?? 0)];
  const pB = [Number(srcB[0] ?? 0), Number(srcB[1] ?? 0), Number(srcB[2] ?? 0)];

  if ([...pA, ...pB].some((n) => !Number.isFinite(n))) {
    return 'Error: point_a and point_b must contain finite numeric coordinates [x, y, z].';
  }

  const dx = pB[0]! - pA[0]!;
  const dy = pB[1]! - pA[1]!;
  const dz = pB[2]! - pA[2]!;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

  return JSON.stringify(
    {
      status: 'success',
      point_a: pA,
      point_b: pB,
      distance_mm: Math.round(dist * 1000) / 1000,
      delta: {
        dx: Math.round(dx * 1000) / 1000,
        dy: Math.round(dy * 1000) / 1000,
        dz: Math.round(dz * 1000) / 1000,
      },
    },
    null,
    2
  );
}

async function handleMcadFindFeatures(args: any): Promise<string> {
  const featureType = String(args?.feature_type || 'all').toLowerCase();
  const resolved = await resolveExistingModelPath(args?.model_path);
  if (!resolved.ok || !resolved.path) {
    return `Error: ${resolved.error}`;
  }

  const cfgB64 = encodeUtf8Base64(JSON.stringify({ path: resolved.path, featureType }));
  return await invokeWithWarmWorker(
    'mcad_find_features',
    { model_path: resolved.path, feature_type: featureType },
    async () => {
      const res = await runMcadPythonScript(buildMcadFeaturesPython(cfgB64), 'find_features');
      if (!res.success) return `Error: ${res.error || res.rawOutput}`;
      return JSON.stringify(res.json, null, 2);
    }
  );
}

async function handleMcadExport(args: any): Promise<string> {
  const projectDir = String(args?.project_dir || '').trim();
  const rawFormats = Array.isArray(args?.formats)
    ? args.formats.map((f: any) => String(f || '').toLowerCase().replace(/^\./, '')).filter(Boolean)
    : [];

  if (rawFormats.length > 0) {
    const invalid = rawFormats.filter((f: string) => !ALLOWED_MCAD_EXPORT_EXTS.has(f));
    if (invalid.length > 0) {
      return `Error: Unsupported export format(s): ${invalid.join(', ')}. Supported: ${Array.from(ALLOWED_MCAD_EXPORT_EXTS).join(', ')}.`;
    }
    const rawIn = args?.input_path || args?.model_path || args?.step_path;
    const warmArgs: Record<string, unknown> = {
      formats: rawFormats,
      verify_export: args?.verify_export !== false,
      ...(projectDir ? { project_dir: projectDir } : {}),
      ...(args?.output_dir ? { output_dir: String(args.output_dir) } : {}),
    };
    if (rawIn) {
      const resolved = await resolveExistingModelPath(rawIn);
      if (!resolved.ok || !resolved.path) return `Error: ${resolved.error}`;
      warmArgs.input_path = resolved.path;
    } else if (!projectDir) {
      const resolved = await resolveExistingModelPath(undefined);
      if (!resolved.ok || !resolved.path) return `Error: ${resolved.error}`;
      warmArgs.input_path = resolved.path;
    }
    return await invokeWithWarmWorker('mcad_export', warmArgs, async () => {
      return 'Error: Batch multi-format export requires the active arc-mcad worker.';
    });
  }

  const format = String(args?.format || 'step').toLowerCase().replace(/^\./, '');
  if (!ALLOWED_MCAD_EXPORT_EXTS.has(format)) {
    return `Error: Unsupported export format '${format}'. Supported: ${Array.from(ALLOWED_MCAD_EXPORT_EXTS).join(', ')}.`;
  }

  const rawInput = args?.input_path || args?.model_path || args?.step_path;
  if (!rawInput && projectDir) {
    return await invokeWithWarmWorker(
      'mcad_export',
      { project_dir: projectDir, format, verify_export: args?.verify_export !== false, ...(args?.output_path ? { output_path: String(args.output_path) } : {}) },
      async () => 'Error: project_dir export requires the active arc-mcad worker.'
    );
  }

  const resolved = await resolveExistingModelPath(rawInput);
  if (!resolved.ok || !resolved.path) {
    return `Error: ${resolved.error}`;
  }

  const defaultOut = `${resolved.path.replace(/\.[^.]+$/, '')}.${format}`;
  const outCheck = validateMcadFilePath(args?.output_path || defaultOut, true);
  if (!outCheck.valid) {
    return `Error: ${outCheck.error}`;
  }

  const cfgB64 = encodeUtf8Base64(
    JSON.stringify({ inputPath: resolved.path, outputPath: outCheck.normalized, format })
  );

  return await invokeWithWarmWorker(
    'mcad_export',
    { input_path: resolved.path, output_path: outCheck.normalized, format, verify_export: args?.verify_export !== false },
    async () => {
      const res = await runMcadPythonScript(buildMcadExportPython(cfgB64), `export_${format}`);
      if (!res.success) return `Error: ${res.error || res.rawOutput}`;
      return JSON.stringify(res.json, null, 2);
    }
  );
}
