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
  const isSchematicStageComplete = false;
  const pcbUnroutedCount = !identityMismatch ? (ecad.pcbCopperDrcReport?.unrouted_count ?? ecad.liveBuildSnapshot?.router_stats?.incomplete ?? 0) : 0;
  const isPcbStageComplete = hasPopulatedPcb && componentCount >= 30 && drcStatus === "PASS" && drcErrors === 0 && pcbUnroutedCount === 0;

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
    recommendedNextAction = `Empty workspace/schematic (0 parts). Call ecad_create_schematic({ project_name: "<descriptive_snake_case_name>", overwrite: true }) (if no project is open) and deep_web_search({ mode: "circuit_design", query: "<full requirements - request >= 35-50+ components across 4-8 blocks>" }) in parallel -> write '${kicadJsonPath || "kicad.json"}' with AT LEAST 30 components (>= 30).`;
  } else if (componentCount > 0 && componentCount < 30) {
    recommendedNextAction = `WARNING: Current schematic only has ${componentCount} components (ARC Circuit requires >= 30 components minimum!). Expand '${kicadJsonPath || "kicad.json"}' via write_file/edit_file with complete power/protection, MCU/clock/debug, transceiver, and I/O blocks so total components >= 30, then run ecad_run_erc.`;
  } else if (ercStatus === "NOT_RUN" && hasSch) {
    recommendedNextAction =
      `Run ecad_run_erc({ sch_path: "${rootSchPath || ""}", auto_repair: true }) and inspect schematic.`;
  } else if (ercStatus === "FAIL") {
    recommendedNextAction = `Fix ${ercErrors} schematic ERC error(s) in '${kicadJsonPath || "kicad.json"}' (or ecad_manage_component / ecad_nets), then re-run ecad_run_erc({ auto_repair: true }).`;
  } else if (!hasPopulatedPcb && ercStatus === "PASS") {
    recommendedNextAction =
      `Schematic ERC PASS. Run ecad_edit_pcb({ pcb_path: "${pcbPath || ""}", action: "auto_layout" }) for 1-shot PCB placement, routing & DRC.`;
  } else if (hasPopulatedPcb && drcStatus === "NOT_RUN") {
    recommendedNextAction =
      `PCB has ${pcbFootprintCount} parts. Run ecad_run_drc({ pcb_path: "${pcbPath || ""}" }) + ecad_snip_view (include F.CrtYd courtyard overview + copper/3D).`;
  } else if (hasPopulatedPcb && drcStatus === "FAIL") {
    recommendedNextAction = `Resolve ${drcErrors} DRC error(s) via ecad_edit_pcb / pcb.json, then re-run ecad_run_drc (or report exact unresolved_positions if blocked).`;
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

  const ecad = useEcadStore.getState();
  const openEcadRoot = ecad.project?.project_root || null;
  const canonical = getCanonicalActiveProject();
  const linkedCircuitRoot = canonical ? deriveLinkedCircuitProjectRoot(canonical.projectRoot) : null;
  const showLinkedArcInfo = Boolean(
    canonical && (!openEcadRoot || isSameOrSubProjectPath(openEcadRoot, linkedCircuitRoot)),
  );
  const circuitsRoot = linkedCircuitRoot && linkedCircuitRoot.includes('/circuits/')
    ? linkedCircuitRoot.slice(0, linkedCircuitRoot.lastIndexOf('/'))
    : '~/.arc/circuits';

  return (
    `<pico_workspace_status>\n` +
    `  workspace_state: ${snap.workspaceState} | active_tab: ${snap.activeTab} | components: ${snap.componentCount} (missing_fp: ${snap.missingFootprintsCount}) | nets: ${snap.netCount}\n` +
    `  active_subsystem: ${snap.activeSubMode} | active_stage: ${snap.activeStageId} ("${snap.activeStageName}") | tracked_by: ${meta.source}\n` +
    `  project_name: "${snap.projectName || 'unbound'}" | project_root: "${openEcadRoot || linkedCircuitRoot || 'none'}" | kicad_json: "${snap.kicadJsonPath || 'none'}" | root_sch: "${snap.rootSchPath || 'none'}" | pcb: "${snap.pcbPath || 'none'}"\n` +
    `  circuits_root: "${circuitsRoot}"` + (showLinkedArcInfo && canonical ? ` | arc_project_info_only: "${canonical.projectName}" | linked_circuit_root: "${linkedCircuitRoot || 'none'}"` : "") + `\n` +
    `  stage_tools: [${snap.stageTools.join(", ")}]\n` +
    `  stage_verification_gates: [${snap.stageVerificationGates.join(" | ")}]\n` +
    `  unified_erc_gate: ${snap.ercStatus} (${snap.ercErrors} errors, ${snap.ercWarnings} warnings)\n` +
    (snap.ercWarningSummary ? `  erc_warnings_detail: ${snap.ercWarningSummary}\n` : "") +
    `  unified_drc_gate: ${snap.drcStatus} (${snap.drcErrors} errors, ${snap.drcWarnings} warnings)\n` +
    (ecad.autoLayoutProgress ? `  auto_layout_live: RUNNING stage ${ecad.autoLayoutProgress.stage}/${ecad.autoLayoutProgress.totalStages} "${ecad.autoLayoutProgress.label}"\n` : "") +
    `  pcb_config: side=${ecad.pcbPlacementSideMode} | density=${ecad.pcbPlacementDensityMode} | layers=${ecad.pcbCopperLayersMode}\n` +
    `  completion_gate: ${completionStatusText}\n` +
    (gateChecklist ? `${gateChecklist}\n` : "") +
    (pcbGateChecklist ? `${pcbGateChecklist}\n` : "") +
    `  fast_path_order: [1:deep_web_search(circuit_design), 2:write_file(kicad.json), 3:ecad_run_erc(auto_repair)+ecad_snip_view, 4:ecad_edit_pcb(auto_layout)->pcb.json/silk_tweaks->ecad_snip_view(F.CrtYd+3D)+ecad_run_drc]\n` +
    `  next_action_directive: ${snap.recommendedNextAction}\n` +
    `</pico_workspace_status>\n` +
    formatCompactDesignMemoryBlock(getActiveProjectKey()) + '\n'
  );
}
