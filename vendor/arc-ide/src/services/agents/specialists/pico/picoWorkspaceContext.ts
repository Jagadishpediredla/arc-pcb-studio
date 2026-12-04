import { useEcadStore } from "../../../../stores/ecadStore";
import { sharedPicoStageManager } from "./picoStageManager";
import { getSchematicStage, listSchematicStages } from "./schematic/schematicStages";
import { getPcbStage, listPcbStages } from "./pcb/pcbStages";
import { formatSchematicGatekeeperChecklist } from "./schematic/schematicStageGatekeeper";
import { formatPcbGatekeeperChecklist } from "./pcb/pcbStageGatekeeper";
import { formatCompactDesignMemoryBlock } from "./picoDesignMemory";
import { getActiveProjectKey } from "./picoLifecycleState";
import { deriveLinkedCircuitProjectRoot } from "../../../ecad/ecadBlankTemplates";

export interface PicoWorkspaceSnapshot {
  workspaceState: "EMPTY_WORKSPACE" | "SCHEMATIC_ONLY" | "SCHEMATIC_AND_PCB";
  activeSubMode: "orchestrator" | "schematic" | "pcb";
  activeStageId: string;
  activeStageName: string;
  projectName: string | null;
  activeTab: string;
  kicadJsonPath: string | null;
  rootSchPath: string | null;
  pcbPath: string | null;
  componentCount: number;
  missingFootprintsCount: number;
  netCount: number;
  ercStatus: "NOT_RUN" | "PASS" | "FAIL";
  ercErrors: number;
  ercWarnings: number;
  ercWarningSummary: string | null;
  drcStatus: "NOT_RUN" | "PASS" | "FAIL";
  drcErrors: number;
  drcWarnings: number;
  allGoodCompleted: boolean;
  identityMismatch: boolean;
  recommendedNextAction: string;
  stageTools: string[];
  stageVerificationGates: string[];
}

export function getCanonicalActiveProject(): { projectRoot: string; projectName: string } | null {
  if (typeof window === "undefined") return null;
  const raw =
    (window as any).__arcActiveProjectPath__ ||
    localStorage.getItem("projectPath") ||
    localStorage.getItem("arc-active-project") ||
    localStorage.getItem("arc-project-path") ||
    "";
  if (!raw || typeof raw !== "string" || !raw.trim()) return null;
  const clean = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const name = clean.split("/").filter(Boolean).pop() || "";
  return { projectRoot: clean, projectName: name };
}

export function isSameOrSubProjectPath(pathA?: string | null, pathB?: string | null): boolean {
  if (!pathA || !pathB) return true;
  const normA = pathA.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const normB = pathB.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!normA || !normB) return true;
  return normA === normB || normA.startsWith(normB + "/") || normB.startsWith(normA + "/");
}

export function computePicoWorkspaceSnapshot(): PicoWorkspaceSnapshot {
  const ecad = useEcadStore.getState();
  const proj = ecad.project;
  const canonical = getCanonicalActiveProject();

  // If a schematic is actively loaded in useEcadStore, that open KiCad schematic IS the user's active ECAD project.
  const identityMismatch = false;
  const effectiveProj = proj;
  const linkedCircuitRoot = canonical ? deriveLinkedCircuitProjectRoot(canonical.projectRoot) : null;
  const projectName = effectiveProj?.name || canonical?.projectName || null;
  const rootSchPath =
    effectiveProj?.root_sch_path ||
    (linkedCircuitRoot && projectName ? `${linkedCircuitRoot}/${projectName}.kicad_sch` : null);
  const kicadJsonPath = effectiveProj?.root_sch_path
    ? `${effectiveProj.root_sch_path.replace(/\\/g, "/").replace(/\/[^/]+$/, "")}/kicad.json`
    : linkedCircuitRoot
    ? `${linkedCircuitRoot}/kicad.json`
    : null;
  const pcbPath =
    effectiveProj?.pcb_path ||
    (linkedCircuitRoot && projectName ? `${linkedCircuitRoot}/${projectName}.kicad_pcb` : null);

  const hasSch = Boolean(effectiveProj?.root_sch_path);
  const hasPcbFile = Boolean(effectiveProj?.pcb_path);
  const pcbFootprintCount = effectiveProj?.pcb_footprints?.length ?? 0;
  const hasPopulatedPcb = hasPcbFile && pcbFootprintCount > 0;
  const workspaceState: PicoWorkspaceSnapshot["workspaceState"] = !effectiveProj
    ? "EMPTY_WORKSPACE"
    : hasSch && hasPopulatedPcb
    ? "SCHEMATIC_AND_PCB"
    : "SCHEMATIC_ONLY";

  const activeSubMode = sharedPicoStageManager.getMode();
  const schStageId = sharedPicoStageManager.getActiveSchematicStage();
  const pcbStageId = sharedPicoStageManager.getActivePcbStage();

  let activeStageId = schStageId as string;
  let activeStageName = "Stage 1: Specs, Companion Parts & Library Grounding";
  let stageTools: string[] = [];
  let stageVerificationGates: string[] = [];

  if (activeSubMode === "pcb") {
    const def = getPcbStage(pcbStageId) ?? listPcbStages()[0];
    activeStageId = def.id;
    activeStageName = def.name;
    stageTools = def.requiredTools;
    stageVerificationGates = def.verificationGates;
  } else {
    const def = getSchematicStage(schStageId) ?? listSchematicStages()[0];
    activeStageId = def.id;
    activeStageName = def.name;
    stageTools = def.requiredTools;
    stageVerificationGates = def.verificationGates;
  }

  // Stale report invalidation: only use erc/drc if identity matches 100%
  const normalizePath = (path?: string | null) => (path || '').replace(/\\/g, '/').toLowerCase();
  const hasCircuit = Boolean(ecad.netlist?.components?.length || effectiveProj?.sch_symbols?.some(symbol => !symbol.reference.startsWith('#')));
  const erc = !identityMismatch && hasCircuit && rootSchPath
    && normalizePath(ecad.ercReport?.target_path) === normalizePath(rootSchPath) ? ecad.ercReport : null;
  const drc = !identityMismatch && hasPopulatedPcb ? ecad.drcReport : null;

  const ercStatus: PicoWorkspaceSnapshot["ercStatus"] = !erc
    ? "NOT_RUN"
    : erc.passed && erc.error_count === 0
    ? "PASS"
    : "FAIL";
  const drcStatus: PicoWorkspaceSnapshot["drcStatus"] = !drc
    ? "NOT_RUN"
    : drc.passed && drc.error_count === 0
    ? "PASS"
    : "FAIL";

  const ercErrors = erc?.error_count ?? 0;
  const ercWarnings = erc?.warning_count ?? 0;
  const drcErrors = drc?.error_count ?? 0;
  const drcWarnings = drc?.warning_count ?? 0;

  let ercWarningSummary: string | null = null;
  if (ercWarnings > 0 && Array.isArray(erc?.violations)) {
    const warnList = erc.violations
      .filter((v: any) => v.severity === "warning" && !v.excluded)
      .slice(0, 4)
      .map((v: any) => `[${v.rule_type}] ${v.description}`);
    if (warnList.length > 0) {
      ercWarningSummary = warnList.join(" | ");
    }
  }

  const componentCount = !identityMismatch
    ? (ecad.netlist?.components?.length ?? proj?.sch_symbols?.length ?? proj?.pcb_footprints?.length ?? 0)
    : 0;
  const missingFootprintsCount = !identityMismatch
    ? (ecad.netlist?.components
        ? ecad.netlist.components.filter((c: any) => !String(c?.footprint || '').trim()).length
        : Array.isArray(proj?.sch_symbols)
          ? proj.sch_symbols.filter((s: any) => !String(s?.footprint || '').trim() && !String(s?.reference || '').startsWith('#')).length
          : 0)
    : 0;
  const netCount = !identityMismatch ? (ecad.netlist?.nets?.length ?? 0) : 0;

  // Strict Stage Verification Integrity Gate:
  // Cannot report completion while still in Stage 1 or 2!
  const isSchematicStageComplete = !hasPopulatedPcb && componentCount >= 30 && ercStatus === "PASS" && ercErrors === 0;
  const isPcbStageComplete = activeSubMode === "pcb" && hasPopulatedPcb && drcStatus === "PASS" && drcErrors === 0;

  const allGoodCompleted =
    !identityMismatch &&
    workspaceState !== "EMPTY_WORKSPACE" &&
    componentCount > 0 &&
    netCount > 0 &&
    ercStatus === "PASS" &&
    ercErrors === 0 &&
    (isSchematicStageComplete || isPcbStageComplete);

  let recommendedNextAction = "";
  if (identityMismatch) {
    recommendedNextAction = `Identity Mismatch: Loaded document belongs to another project. Please load or create the schematic for '${projectName}' before proceeding.`;
  } else if (workspaceState === "EMPTY_WORKSPACE" || (hasSch && componentCount === 0)) {
    recommendedNextAction =
      `Empty workspace/schematic detected (0 components). Call ecad_create_schematic({ project_name: "<descriptive_name>" }) (if no project is open) and deep_web_search({ mode: "circuit_design", query: "<full requirements — request a complete >= 35-50+ component production circuit across 4-8 blocks>" }) in parallel, then author '${kicadJsonPath || "kicad.json"}' with AT LEAST 30 components (>= 30 components minimum) via write_file.`;
  } else if (ercStatus === "NOT_RUN" && hasSch) {
    recommendedNextAction =
      `MODE B (Loaded File Audit): Inspect '${kicadJsonPath || "others/circuit/kicad.json"}' (auto-extracted from .kicad_sch) or ecad_manage_layout({ action: "list_structure" }), and run ecad_lint_and_repair_schematic + ecad_run_erc.`;
  } else if (ercStatus === "FAIL") {
    recommendedNextAction = `Repair ${ercErrors} schematic ERC/linter error(s) via edit_file on '${kicadJsonPath || "kicad.json"}', ecad_manage_component, ecad_nets, or ecad_lint_and_repair_schematic({ auto_repair: true }), then re-run ecad_run_erc until 0 errors.`;
  } else if (componentCount > 0 && componentCount < 30) {
    recommendedNextAction =
      `WARNING: Current schematic only has ${componentCount} components (ARC Circuit requires >= 30 components minimum!). Expand '${kicadJsonPath || "kicad.json"}' via write_file/edit_file with complete power/protection, MCU/clock/debug, transceiver, and I/O blocks so total components >= 30, then run ecad_run_erc.`;
  } else if (!hasPopulatedPcb && ercStatus === "PASS") {
    recommendedNextAction =
      "ALL GOOD & SCHEMATIC COMPLETED: Schematic ERC is PASS (0 errors) with >= 30 components. Capture schematic visual verification via ecad_snip_view and present the completed design summary. Do NOT manually run PCB stages unless explicitly asked — ARC Circuit automatically synthesizes, places, and routes the PCB directly when the user clicks on the PCB view. If the user later asks to move or tweak a PCB component, use ecad_edit_pcb directly.";
  } else if (hasPopulatedPcb && drcStatus === "NOT_RUN") {
    recommendedNextAction =
      `Schematic ERC is PASS (0 errors) and PCB has ${pcbFootprintCount} footprints. Continue PCB stages (auto_place_board -> add_zone GND -> autoroute -> place_silkscreen_refs) and run unified PCB DRC (ecad_run_drc).`;
  } else if (hasPopulatedPcb && drcStatus === "FAIL") {
    recommendedNextAction = `Repair ${drcErrors} PCB DRC/connectivity/clearance error(s) using ecad_edit_pcb, then re-run ecad_run_drc until 0 errors.`;
  } else {
    recommendedNextAction =
      "ALL GOOD & COMPLETED: Both Schematic Unified ERC (0 errors) and PCB Unified DRC (0 errors, 0 unrouted nets) pass. Visually inspect 2D & 3D views (ecad_snip_view) and present the final engineering sign-off summary.";
  }

  return {
    workspaceState,
    activeSubMode,
    activeStageId,
    activeStageName,
    projectName,
    activeTab: String(ecad.activeTab || 'schematic'),
    kicadJsonPath,
    rootSchPath,
    pcbPath,
    componentCount,
    missingFootprintsCount,
    netCount,
    ercStatus,
    ercErrors,
    ercWarnings,
    ercWarningSummary,
    drcStatus,
    drcErrors,
    drcWarnings,
    allGoodCompleted,
    identityMismatch,
    recommendedNextAction,
    stageTools,
    stageVerificationGates,
  };
}

export function buildPicoWorkspaceStatusBlock(): string {
  const snap = computePicoWorkspaceSnapshot();
  const gateChecklist = formatSchematicGatekeeperChecklist(snap.rootSchPath);
  const pcbGateChecklist = formatPcbGatekeeperChecklist(snap.pcbPath);
  const meta = sharedPicoStageManager.getLifecycleMeta();

  let completionStatusText = "IN_PROGRESS (Gates pending)";
  if (snap.identityMismatch) {
    completionStatusText = "IDENTITY_MISMATCH (Loaded document belongs to different project)";
  } else if (snap.allGoodCompleted) {
    completionStatusText = snap.ercWarnings > 0
      ? `ALL_GOOD_COMPLETED_WITH_WARNINGS (${snap.ercWarnings} warnings acknowledged)`
      : "ALL_GOOD_COMPLETED (Ready for final sign-off)";
  } else if (snap.componentCount === 0) {
    completionStatusText = "STAGE_INCOMPLETE (Empty Schematic: 0 components)";
  } else if (snap.ercStatus === "FAIL") {
    completionStatusText = `VERIFICATION_FAILED (${snap.ercErrors} ERC errors)`;
  } else {
    completionStatusText = `IN_PROGRESS (${snap.activeStageId}: ${snap.activeStageName})`;
  }

  const canonical = getCanonicalActiveProject();
  const linkedCircuitRoot = canonical ? deriveLinkedCircuitProjectRoot(canonical.projectRoot) : null;
  const circuitsRoot = linkedCircuitRoot && linkedCircuitRoot.includes('/circuits/')
    ? linkedCircuitRoot.slice(0, linkedCircuitRoot.lastIndexOf('/'))
    : '~/.arc/circuits';

  return (
    `<pico_workspace_status>\n` +
    `  workspace_state: ${snap.workspaceState} | active_tab: ${snap.activeTab} | components: ${snap.componentCount} (missing_fp: ${snap.missingFootprintsCount}) | nets: ${snap.netCount}\n` +
    `  active_subsystem: ${snap.activeSubMode} | active_stage: ${snap.activeStageId} ("${snap.activeStageName}") | tracked_by: ${meta.source}\n` +
    `  project_name: "${snap.projectName || 'unbound'}" | project_root: "${useEcadStore.getState().project?.project_root || linkedCircuitRoot || 'none'}" | kicad_json: "${snap.kicadJsonPath || 'none'}" | root_sch: "${snap.rootSchPath || 'none'}" | pcb: "${snap.pcbPath || 'none'}"\n` +
    `  circuits_root: "${circuitsRoot}"` + (canonical ? ` | arc_project_info_only: "${canonical.projectName}" | linked_circuit_root: "${linkedCircuitRoot || 'none'}"` : "") + `\n` +
    `  stage_tools: [${snap.stageTools.join(", ")}]\n` +
    `  stage_verification_gates: [${snap.stageVerificationGates.join(" | ")}]\n` +
    `  unified_erc_gate: ${snap.ercStatus} (${snap.ercErrors} errors, ${snap.ercWarnings} warnings)\n` +
    (snap.ercWarningSummary ? `  erc_warnings_detail: ${snap.ercWarningSummary}\n` : "") +
    `  unified_drc_gate: ${snap.drcStatus} (${snap.drcErrors} errors, ${snap.drcWarnings} warnings)\n` +
    `  completion_gate: ${completionStatusText}\n` +
    (gateChecklist ? `${gateChecklist}\n` : "") +
    (pcbGateChecklist ? `${pcbGateChecklist}\n` : "") +
    `  fast_path_order: [1:run_script/batch_lookup, 2:kicad.json_or_run_pcb_script, 3:summarize_board_sections+inspect_spatial_map, 4:ecad_run_erc/ecad_run_drc+ecad_snip_view]\n` +
    `  extra_tool_servers: [arc-stages(schematic/ERC/snip), arc-pcb(ecad_edit_pcb/ecad_run_drc/ecad_export), arc-3d(ecad_visualize/snip_ui)]\n` +
    `  next_action_directive: ${snap.recommendedNextAction}\n` +
    `</pico_workspace_status>\n` +
    formatCompactDesignMemoryBlock(getActiveProjectKey()) + '\n'
  );
}
