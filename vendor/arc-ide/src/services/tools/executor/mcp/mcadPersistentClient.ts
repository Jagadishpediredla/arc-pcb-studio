/**
 * Persistent Warm MCP Worker Router & Atomic `mcad_build_and_verify` Payload Builder.
 * Routes MCAD tool calls through a resident `arc-mcad` MCP session when active
 * (avoiding 2.5–6s Python/OpenCASCADE cold starts per call) with deterministic fallback.
 */

export interface McadWorkerTransport {
  isWarmServerAvailable(serverName: string): boolean;
  callWarmTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<string>;
  callSubprocessFallback(toolName: string, args: Record<string, unknown>): Promise<string>;
}

export interface AtomicMcadVerifyRequest {
  name: string;
  script: string;
  outputDir?: string;
  pcbStepPath?: string;
  minClearanceMm?: number;
  expectedMountingHoles?: number;
  pcbEnvelopeMm?: {
    width_mm: number;
    height_mm: number;
    required_inner_z_mm: number;
    wall_thickness_mm: number;
  };
  sectionPlanes?: Array<{ plane: 'XY' | 'XZ' | 'YZ'; offset_mm: number }>;
  exportGlb?: boolean;
}

export interface McadDispatchMeta {
  transport: 'warm_mcp_worker' | 'subprocess_fallback';
  latencyMs: number;
  rawResponse: string;
}

const DEFAULT_MCAD_SERVER = 'arc-mcad';

/**
 * Dispatches an MCAD tool call via the warm resident MCP worker when available,
 * falling back cleanly to one-shot execution if the resident server is offline or errors on transport.
 */
export async function dispatchMcadWithWarmWorker(
  toolName: string,
  args: Record<string, unknown>,
  transport: McadWorkerTransport,
  serverName: string = DEFAULT_MCAD_SERVER
): Promise<McadDispatchMeta> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (transport.isWarmServerAvailable(serverName)) {
    try {
      const rawResponse = await transport.callWarmTool(serverName, toolName, args);
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        transport: 'warm_mcp_worker',
        latencyMs: Math.max(0, Math.round(t1 - t0)),
        rawResponse,
      };
    } catch {
      // Transport failure -> transparently degrade to subprocess fallback
    }
  }
  const rawResponse = await transport.callSubprocessFallback(toolName, args);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    transport: 'subprocess_fallback',
    latencyMs: Math.max(0, Math.round(t1 - t0)),
    rawResponse,
  };
}

/**
 * Builds a normalized request payload for atomic single-call `mcad_build_and_verify`,
 * defaulting to dual orthogonal XZ + YZ cutaways so wall thickness & standoff seating are always audited.
 */
export function buildAtomicMcadVerifyPayload(req: AtomicMcadVerifyRequest): Record<string, unknown> {
  const safeName = String(req.name || 'enclosure').replace(/[^a-zA-Z0-9_-]/g, '_') || 'enclosure';
  return {
    name: safeName,
    script: req.script.trim(),
    output_dir: req.outputDir,
    pcb_step_path: req.pcbStepPath || null,
    min_clearance_mm: req.minClearanceMm ?? 0.4,
    expected_holes: req.expectedMountingHoles ?? 0,
    pcb_envelope_mm: req.pcbEnvelopeMm || null,
    section_planes: req.sectionPlanes ?? [
      { plane: 'XZ', offset_mm: 0.0 },
      { plane: 'YZ', offset_mm: 0.0 },
    ],
    export_glb: req.exportGlb !== false,
  };
}

/**
 * Formats an atomic verify JSON result into a concise, high-signal markdown summary
 * for the agent context (saves ~60% tokens vs raw verbose CAD dumps).
 */
export function formatAtomicVerifySummary(result: Record<string, any>): string {
  const dims = result?.metrics?.dimensions_mm;
  const dimStr = dims ? `${dims.x}x${dims.y}x${dims.z} mm` : 'unknown';
  const volStr = result?.metrics?.volume_mm3 !== undefined ? `${result.metrics.volume_mm3} mm³` : 'unknown';
  const dfm = result?.dfm || { passed: false, score_out_of_100: 0, errors: [], warnings: [] };
  const clr = result?.clearance;
  const clrLine = clr
    ? `Clearance: min=${clr.min_distance_mm}mm (req >= ${clr.required_clearance_mm}mm), collision=${clr.has_collision}, interference=${clr.interference_volume_mm3}mm³`
    : 'Clearance: skipped (no PCB STEP attached)';
  const sections = Array.isArray(result?.sections)
    ? result.sections.map((s: any) => `${s.plane}@${s.offset_mm}mm(${s.area_mm2}mm²)`).join(', ')
    : 'none';
  const lines = [
    `MCAD Atomic Build & Verify [${String(result?.status || 'unknown').toUpperCase()}] — ${result?.name || 'part'}`,
    `Envelope: ${dimStr} | Volume: ${volStr} | Cylindrical features: ${result?.cylindrical_feature_count ?? 0}`,
    clrLine,
    `Sections: ${sections}`,
    `DFM Score: ${dfm.score_out_of_100}/100 (errors=${dfm.error_count ?? dfm.errors?.length ?? 0}, warnings=${dfm.warning_count ?? dfm.warnings?.length ?? 0})`,
  ];
  for (const err of dfm.errors || []) {
    lines.push(`  [ERROR ${err.rule}] ${err.message} -> Fix: ${err.fix}`);
  }
  return lines.join('\n');
}
