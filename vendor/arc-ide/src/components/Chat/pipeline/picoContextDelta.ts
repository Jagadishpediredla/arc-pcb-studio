import { useEcadStore } from '../../../stores/ecadStore';
import { getCanonicalActiveProject } from '../../../services/agents/specialists/pico/picoWorkspaceContext';
import { deriveLinkedCircuitProjectRoot } from '../../../services/ecad/ecadBlankTemplates';
import { buildPicoWorkspaceStatusBlock } from '../../../services/agents/specialists/pico/picoWorkspaceContext';
import { resolveUserHomeDirSync } from '../../../utils/lifecycleDisposable';

function buildPicoSessionStorageBlock(sessionId: string): string {
    const home = resolveUserHomeDirSync();
    const sessionRoot = home
        ? `${home.replace(/\\/g, '/').replace(/\/+$/, '')}/.arc/sessions/${sessionId}`
        : `~/.arc/sessions/${sessionId}`;
    return (
        `<session_storage>
` +
        `  session_id: ${sessionId}
` +
        `  session_root: ${sessionRoot}
` +
        `  images_dir: ${sessionRoot}/images (ecad_snip_view & snip_ui captures are auto-saved here and returned as image_path)
` +
        `  user_uploaded_dir: ${sessionRoot}/user_uploaded (user-uploaded images & files)
` +
        `  artifacts_dir: ${sessionRoot}/chat_artifacts
` +
        `  logs_dir: ${sessionRoot}/logs
` +
        `</session_storage>`
    );
}

interface EcadRasterState {
    project: string;
    projectRoot: string;
    rootSchPath: string;
    pcbPath: string;
    activeTab: string;
    activeSheet: string;
    compCount: number;
    netCount: number;
    selectedRef: string;
    selectedNet: string;
    ercStatus: string;
    drcStatus: string;
}

const ecadRasterCache = new Map<string, EcadRasterState>();

export function computePicoSystemContextDelta(sessionId?: string, forceInitial = false): string {
    try {
        const ecad = useEcadStore.getState();
        const proj = ecad.project;
        const currentProjName = proj?.name || '';
        const projectRoot = proj?.project_root || '';
        const rootSchPath = proj?.root_sch_path || '';
        const pcbPath = proj?.pcb_path || '';
        const activeTab = String(ecad.activeTab || 'schematic');
        const activeSheetPath = proj?.sheets?.[ecad.activeSheetIndex] || proj?.root_sch_path || 'none';
        const compCount = ecad.netlist?.components?.length ?? proj?.sch_symbols?.length ?? proj?.pcb_footprints?.length ?? 0;
        const netCount = ecad.netlist?.nets?.length ?? 0;
        const selectedRef = ecad.selectedRef || '';
        const selectedNet = ecad.selectedNet || '';
        const ercRep = ecad.ercReport;
        const ercStatus = ercRep ? `${ercRep.passed ? 'PASS' : 'FAIL'} (${ercRep.error_count}E/${ercRep.warning_count}W)` : 'none';
        const drcRep = ecad.drcReport;
        const drcStatus = drcRep ? `${drcRep.passed ? 'PASS' : 'FAIL'} (${drcRep.error_count}E/${drcRep.warning_count}W)` : 'none';

        const sessionKey = sessionId || 'spec_pico_arc_circuit_primary';
        const cached = forceInitial ? undefined : ecadRasterCache.get(sessionKey);

        const hasChanged = !cached ||
            cached.project !== currentProjName ||
            cached.projectRoot !== projectRoot ||
            cached.rootSchPath !== rootSchPath ||
            cached.pcbPath !== pcbPath ||
            cached.activeTab !== activeTab ||
            cached.activeSheet !== activeSheetPath ||
            cached.compCount !== compCount ||
            cached.netCount !== netCount ||
            cached.selectedRef !== selectedRef ||
            cached.selectedNet !== selectedNet ||
            cached.ercStatus !== ercStatus ||
            cached.drcStatus !== drcStatus;

        if (!hasChanged) {
            return '';
        }

        ecadRasterCache.set(sessionKey, {
            project: currentProjName,
            projectRoot,
            rootSchPath,
            pcbPath,
            activeTab,
            activeSheet: activeSheetPath,
            compCount,
            netCount,
            selectedRef,
            selectedNet,
            ercStatus,
            drcStatus,
        });

        const sessionStorageBlock = buildPicoSessionStorageBlock(sessionKey);
        const picoStatusBlock = buildPicoWorkspaceStatusBlock();
        const ecadBlock = buildEcadContextBlock();
        return [sessionStorageBlock, picoStatusBlock, ecadBlock].map((b) => b.trim()).filter(Boolean).join('\n\n');
    } catch {
        return '';
    }
}

export function resetEcadRasterCache(sessionId?: string): void {
    if (sessionId) {
        ecadRasterCache.delete(sessionId);
    } else {
        ecadRasterCache.clear();
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('arc-new-chat', () => resetEcadRasterCache());
    window.addEventListener('arc-project-change', () => resetEcadRasterCache());
    window.addEventListener('arc-subagent-session-updated', (e: Event) => {
        const detail = (e as CustomEvent)?.detail;
        if (Array.isArray(detail?.messages) && detail.messages.length === 0) {
            resetEcadRasterCache(detail.sessionId || undefined);
            if (detail.sessionId === 'spec_pico_arc_circuit_primary') {
                resetEcadRasterCache('subagent_PICO');
            }
        }
    });
}

export function buildEcadContextBlock(): string {
    const ecad = useEcadStore.getState();
    const proj = ecad.project;
    const canonical = getCanonicalActiveProject();
    const linkedCircuitRoot = canonical ? deriveLinkedCircuitProjectRoot(canonical.projectRoot) : null;
    const circuitsRoot = linkedCircuitRoot && linkedCircuitRoot.includes('/circuits/')
        ? linkedCircuitRoot.slice(0, linkedCircuitRoot.lastIndexOf('/'))
        : '~/.arc/circuits';
    if (!proj) {
        const recents = (ecad.recentFiles || []).slice(0, 5).map((r) => `${r.name} (${r.path})`).join(' | ');
        return (
            `<ecad_context>\n` +
            `  project: none (empty workspace)\n` +
            `  circuits_root: ${circuitsRoot}` + (canonical ? ` | arc_project_info_only: ${canonical.projectName} | linked_circuit_root: ${linkedCircuitRoot || 'none'}` : '') + `\n` +
            `  active_view: ${ecad.activeTab || 'schematic'}\n` +
            (recents ? `  recent_projects: ${recents}\n` : '') +
            `</ecad_context>\n`
        );
    }

    // Always report the currently loaded KiCad project in useEcadStore so Pico works on the exact schematic opened by the user

    const sheets = proj.sheets || [];
    const totalSheets = Math.max(sheets.length, 1);
    const sheetIdx = Math.min(Math.max(ecad.activeSheetIndex, 0), totalSheets - 1);
    const activeSheetPath = sheets[sheetIdx] || proj.root_sch_path || 'none';
    const activeSheetName = activeSheetPath.split(/[\\/]/).pop() || activeSheetPath;

    const vm = ecad.viewportMeta;
    let viewDetails = '';
    if (ecad.activeTab === 'schematic') {
        viewDetails = `schematic (sheet=${sheetIdx + 1}/${totalSheets} "${activeSheetName}", zoom=${vm.schematicZoomPct}%, center=[${vm.schematicCenterX}, ${vm.schematicCenterY}])`;
    } else if (ecad.activeTab === 'pcb_2d') {
        const visLayers = Object.entries(ecad.layerVisibility)
            .filter(([, v]) => v)
            .map(([k]) => k);
        viewDetails = `pcb_2d (side=${ecad.pcb2dSideMode}, flipped=${ecad.pcb2dFlipped}, rot=${ecad.pcb2dRotationDeg}deg, stack_3d=${ecad.pcb2dStack3d}, zoom=${vm.pcb2dZoomPct}%, center=[${vm.pcb2dCenterX}, ${vm.pcb2dCenterY}], visible_layers=[${visLayers.slice(0, 10).join(', ')}])`;
    } else {
        viewDetails = `pcb_3d (camera=${vm.pcb3dPreset}, dist_ratio=${vm.pcb3dDistanceRatio}x, xray_layers=${ecad.pcb3dXray}, show_parts=${ecad.pcb3dShowParts}, spotlight_dim=${ecad.pcb3dDimOthers})`;
    }

    let selectedCompLine = 'none';
    if (ecad.selectedRef) {
        const upper = ecad.selectedRef.toUpperCase();
        const netComp = (ecad.netlist?.components || []).find((c) => c.reference.toUpperCase() === upper);
        const fpMeta = (proj.pcb_footprints || []).find((f) => f.reference.toUpperCase() === upper);
        const schMeta = (proj.sch_symbols || []).find((s) => s.reference.toUpperCase() === upper);
        const parts: string[] = [ecad.selectedRef];
        const val = netComp?.value || fpMeta?.value || schMeta?.value;
        if (val) parts.push(`val="${val}"`);
        if (netComp?.footprint) parts.push(`fp="${netComp.footprint}"`);
        if (fpMeta) {
            parts.push(`side=${fpMeta.side}/${fpMeta.layer}`);
            parts.push(`pcb_xy=[${Math.round(fpMeta.x * 100) / 100}, ${Math.round(fpMeta.y * 100) / 100}]`);
        }
        if (schMeta) {
            parts.push(`sch_sheet=P${schMeta.sheet_index + 1}`);
            parts.push(`sch_xy=[${Math.round(schMeta.x * 100) / 100}, ${Math.round(schMeta.y * 100) / 100}]`);
        }
        if (netComp?.pins && netComp.pins.length > 0) {
            const pinPreview = netComp.pins
                .slice(0, 8)
                .map((p) => `${p.pin_num}:${p.net_name || p.pin_name || 'NC'}`)
                .join(', ');
            parts.push(`pins=[${pinPreview}${netComp.pins.length > 8 ? ', ...' : ''}]`);
        }
        selectedCompLine = parts.join(' | ');
    }

    let selectedNetLine = 'none';
    if (ecad.selectedNet) {
        const netObj = (ecad.netlist?.nets || []).find((n) => n.name === ecad.selectedNet);
        if (netObj && netObj.nodes.length > 0) {
            const nodesPreview = netObj.nodes
                .slice(0, 12)
                .map((nd) => `${nd.ref_des}.${nd.pin}`)
                .join(', ');
            selectedNetLine = `${ecad.selectedNet} (${netObj.nodes.length} nodes: ${nodesPreview}${netObj.nodes.length > 12 ? ', ...' : ''})`;
        } else {
            selectedNetLine = ecad.selectedNet;
        }
    }

    const formatValidation = (rep: typeof ecad.ercReport) => {
        if (!rep) return 'not_run';
        const base = `${rep.passed ? 'PASS' : 'FAIL'} (${rep.error_count} errors, ${rep.warning_count} warnings)`;
        if (rep.error_count > 0 && Array.isArray(rep.violations)) {
            const topErrs = rep.violations
                .filter((v) => v.severity === 'error' && !v.excluded)
                .slice(0, 3)
                .map((v) => `[${v.rule_type}] ${v.description}`)
                .join('; ');
            if (topErrs) return `${base} — top_errors: ${topErrs}`;
        }
        return base;
    };

    const compCount = ecad.netlist?.components?.length ?? proj.sch_symbols?.length ?? proj.pcb_footprints?.length ?? 0;
    const netCount = ecad.netlist?.nets?.length ?? 0;

    const ecadBlock = (
        `<ecad_context>\n` +
        `  project: ${proj.name} (${proj.project_root})\n` +
        `  files: root_sch="${proj.root_sch_path || 'none'}" | active_sheet="${activeSheetPath}" | pcb="${proj.pcb_path || 'none'}"\n` +
        `  active_view: ${viewDetails}\n` +
        `  counts: ${compCount} components, ${netCount} nets, ${totalSheets} schematic sheet(s)\n` +
        `  selected_ref: ${selectedCompLine}\n` +
        `  selected_net: ${selectedNetLine}\n` +
        `  erc_status: ${formatValidation(ecad.ercReport)}\n` +
        `  drc_status: ${formatValidation(ecad.drcReport)}\n` +
        `</ecad_context>\n`
    );

    return ecadBlock;
}
