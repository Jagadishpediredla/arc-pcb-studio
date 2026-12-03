import { useEcadStore } from '../../stores/ecadStore';
import type { McadModelStats } from './mcadMeshBatcher';

export interface ActiveEcadPcbSummary {
  hasProject: boolean;
  hasPcb: boolean;
  projectName: string | null;
  projectRoot: string | null;
  pcbPath: string | null;
  glbPath: string | null;
  boardWidthMm: number | null;
  boardHeightMm: number | null;
  footprintCount: number;
  tallOrEdgeRefs: string[];
}

export function getActiveEcadPcbSummary(): ActiveEcadPcbSummary {
  const st = useEcadStore.getState();
  const proj = st.project;
  if (!proj) {
    return {
      hasProject: false,
      hasPcb: false,
      projectName: null,
      projectRoot: null,
      pcbPath: null,
      glbPath: null,
      boardWidthMm: null,
      boardHeightMm: null,
      footprintCount: 0,
      tallOrEdgeRefs: [],
    };
  }

  const bounds = proj.pcb_board_bounds;
  const boardWidthMm =
    bounds && Number.isFinite(bounds.max_x - bounds.min_x)
      ? Math.round((bounds.max_x - bounds.min_x) * 100) / 100
      : null;
  const boardHeightMm =
    bounds && Number.isFinite(bounds.max_y - bounds.min_y)
      ? Math.round((bounds.max_y - bounds.min_y) * 100) / 100
      : null;

  const footprints = proj.pcb_footprints || [];
  const edgeOrConnectorPattern = /usb|conn|hdr|jack|j\d+|sw\d+|btn|led|pwr|dc|rj45|sd|sim|ant/i;
  const tallOrEdgeRefs = footprints
    .filter((f) => edgeOrConnectorPattern.test(`${f.reference} ${f.value}`))
    .slice(0, 12)
    .map((f) => `${f.reference} (${f.value || 'part'} @ ${f.x.toFixed(1)},${f.y.toFixed(1)}mm)`);

  return {
    hasProject: true,
    hasPcb: Boolean(proj.pcb_path),
    projectName: proj.name || 'KiCad_PCB',
    projectRoot: proj.project_root || null,
    pcbPath: proj.pcb_path || null,
    glbPath: st.pcb3dGlbPath || null,
    boardWidthMm,
    boardHeightMm,
    footprintCount: footprints.length,
    tallOrEdgeRefs,
  };
}

/**
 * Generates (if needed) and imports the currently active KiCad PCB's 3D GLB model into the MCAD studio.
 */
export async function importActiveKicadPcbToMcad(): Promise<{
  glbPath: string;
  summary: ActiveEcadPcbSummary;
}> {
  const st = useEcadStore.getState();
  if (!st.project?.pcb_path) {
    throw new Error('No active KiCad PCB (.kicad_pcb) open in Electronics. Open a KiCad project first.');
  }

  if (!st.pcb3dGlbPath) {
    await st.renderPcb3d(false);
  }

  const latest = useEcadStore.getState();
  if (!latest.pcb3dGlbPath) {
    throw new Error(latest.lastError || 'Failed generating 3D GLB from active KiCad PCB.');
  }

  return {
    glbPath: latest.pcb3dGlbPath,
    summary: getActiveEcadPcbSummary(),
  };
}

/**
 * Runs native Rust + kicad-cli `pcb export step --subst-models` so Arc has exact B-Rep geometry
 * to design CNC / 3D-printed enclosures around the KiCad PCB.
 */
export async function exportActivePcbStepForAgent(): Promise<string> {
  const st = useEcadStore.getState();
  if (!st.project?.pcb_path || !st.project?.project_root) {
    throw new Error('No active KiCad PCB (.kicad_pcb) available for STEP export.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<string>('mcad_export_pcb_step', {
    projectRoot: st.project.project_root,
    pcbPath: st.project.pcb_path,
  });
}

/**
 * Sends a rich ECAD -> Enclosure design context mention directly to Arc Chat.
 */
export function mentionEnclosureDesignToArc(params: {
  stats: McadModelStats | null;
  ecadSummary: ActiveEcadPcbSummary;
  stepPath?: string | null;
  modelUrl?: string | null;
  wallThicknessMm?: number;
  pcbClearanceMm?: number;
}): void {
  if (typeof window === 'undefined') return;
  const {
    stats,
    ecadSummary,
    stepPath,
    modelUrl,
    wallThicknessMm = 2.0,
    pcbClearanceMm = 0.6,
  } = params;

  const dims = stats
    ? `${stats.assemblySize.x.toFixed(1)} × ${stats.assemblySize.y.toFixed(1)} × ${stats.assemblySize.z.toFixed(1)} mm`
    : ecadSummary.boardWidthMm && ecadSummary.boardHeightMm
      ? `${ecadSummary.boardWidthMm} × ${ecadSummary.boardHeightMm} mm`
      : 'active viewport assembly';

  const label = ecadSummary.projectName
    ? `Design Enclosure for ${ecadSummary.projectName}`
    : 'Design Product Enclosure';

  const connectorNote =
    ecadSummary.tallOrEdgeRefs.length > 0
      ? `\nDetected edge/I/O footprints: ${ecadSummary.tallOrEdgeRefs.join(', ')}.`
      : '';

  const stepNote = stepPath ? `\nKiCad PCB STEP exported at: ${stepPath}` : '';

  const contextPrompt = [
    `Using mcad_build (build123d / OpenCASCADE), design a manufacturable 2-piece enclosure (Bottom Chassis + Top Lid with snap-fit/screw bosses, M2.5 PCB standoffs, and connector cutouts) around this PCB assembly.`,
    `Assembly envelope: ${dims} (${stats?.partList.length || 0} 3D parts).`,
    `Target wall thickness: ${wallThicknessMm} mm, PCB perimeter clearance: ${pcbClearanceMm} mm.`,
    modelUrl && !modelUrl.startsWith('blob:') ? `Active 3D asset: ${modelUrl}` : '',
    connectorNote,
    stepNote,
    ecadSummary.pcbPath ? `Extract exact mounting holes, N/S/E/W port cutouts, THT bottom protrusion, and thermal zones from: ${ecadSummary.pcbPath} (via kicad_pcb_to_mcad_spec.py).` : '',
    `Apply DFM tolerances (wall >= ${wallThicknessMm}mm, PCB clearance ${pcbClearanceMm}mm, lip clearance 0.20mm, fillets LAST) and run mcad_clearance + mcad_cross_section to verify 0 mm3 interference before exporting .STEP + .STL.`,
  ]
    .filter(Boolean)
    .join('\n');

  window.dispatchEvent(new CustomEvent('arc-open-chat'));
  window.dispatchEvent(
    new CustomEvent('mention-to-ai', {
      detail: {
        type: 'mcad-part',
        label,
        source: 'mcad',
        icon: 'deployed_code',
        color: '#10B981',
        value: contextPrompt,
      },
    })
  );
}
