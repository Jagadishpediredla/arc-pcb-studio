/**
 * picoLifecycleTracker.ts — System-Authoritative Turn & Tool Lifecycle Tracker for PICO.
 *
 * Reconciles PICO mode/stage at turn start and deterministically tracks every ECAD tool
 * execution so small or large models never lose mode/stage synchronization.
 */

import { useEcadStore } from '../../../../stores/ecadStore';
import { PicoStageManager, sharedPicoStageManager } from './picoStageManager';
import { getSchematicStage, SchematicStageId } from './schematic/schematicStages';
import { getPcbStage, PcbStageId } from './pcb/pcbStages';
import { recordPcbAction, recordPcbDrcResult } from './pcb/pcbStageGatekeeper';
import { getSchematicWorkflowState } from './schematic/schematicStageGatekeeper';
import {
    getActiveProjectKey,
    getPicoLifecycleState,
    normProjectKey,
    persistLifecycle,
    PicoLifecycleState,
    restoreLifecycleIfProjectChanged,
    safeParseJson,
} from './picoLifecycleState';

/**
 * Reconciles lifecycle state at the beginning of each PICO turn from active project + user prompt.
 * Never overrides an active explicit stage unless the project changed or mode is still orchestrator.
 */
export function reconcilePicoLifecycleForTurn(
    userPrompt: string,
    manager: PicoStageManager = sharedPicoStageManager
): PicoLifecycleState {
    const projectKey = getActiveProjectKey();
    restoreLifecycleIfProjectChanged(manager, projectKey);

    const text = (userPrompt || '').trim();
    const curMode = manager.getMode();
    let ecad: ReturnType<typeof useEcadStore.getState> | null = null;
    try {
        ecad = useEcadStore.getState();
    } catch {
        ecad = null;
    }
    const proj = ecad?.project ?? null;

    const asksPcb = /\b(pcb|layout|autoroute|route\s+(?:the\s+)?board|footprint|gerber|drc|copper\s+pour|ground\s+plane|3d\s+board|silkscreen|sync[_\s]+from[_\s]+schematic)\b/i.test(text);
    const asksSch = /\b(schematic|circuit|block|erc|wire|wiring|netlist|symbol|datasheet|power\s+supply|mcu|esp32|stm32|rp2040|create\s+(?:a\s+)?(?:board|design|project))\b/i.test(text);

    if (curMode === 'orchestrator') {
        if (asksPcb && !asksSch) {
            manager.applyLifecycleUpdate({
                mode: 'pcb',
                pcbStage: manager.getActivePcbStage(),
                source: 'system',
                reason: 'turn intent: PCB',
                projectKey,
                blockedReason: null,
            });
            persistLifecycle(manager, projectKey);
        } else if (asksSch) {
            const wf = getSchematicWorkflowState(proj?.root_sch_path);
            let inferredStage: SchematicStageId = manager.getActiveSchematicStage();
            if (wf?.ercPassed) inferredStage = 'stage_3_verify_erc';
            else if (wf && wf.allocatedBlocks.length > 0 && wf.allocatedBlocks.every((b) => b.built)) inferredStage = 'stage_3_verify_erc';
            else if (wf && (wf.symbolsVerifiedCount > 0 || wf.sheetPlanned)) inferredStage = 'stage_2_compile_schematic';
            else if (proj?.root_sch_path && (proj.sch_symbols?.length ?? 0) > 0) inferredStage = 'stage_3_verify_erc';
            manager.applyLifecycleUpdate({
                mode: 'schematic',
                schematicStage: inferredStage,
                source: 'system',
                reason: 'turn intent: schematic',
                projectKey,
                blockedReason: null,
            });
            persistLifecycle(manager, projectKey);
        } else if (proj) {
            const tab = ecad?.activeTab;
            if ((tab === 'pcb_2d' || tab === 'pcb_3d') && proj.pcb_path) {
                manager.applyLifecycleUpdate({
                    mode: 'pcb',
                    pcbStage: manager.getActivePcbStage(),
                    source: 'system',
                    reason: 'active PCB workspace tab',
                    projectKey,
                    blockedReason: null,
                });
                persistLifecycle(manager, projectKey);
            }
        }
    }

    return getPicoLifecycleState(manager);
}

/**
 * Deterministic system tracker invoked after EVERY ECAD tool execution.
 * Advances mode and stage automatically from real tool outputs so models never lose stage state.
 */
export function syncPicoLifecycleFromTool(
    toolName: string,
    args: Record<string, any> = {},
    rawResult?: string,
    manager: PicoStageManager = sharedPicoStageManager
): PicoLifecycleState {
    if (!toolName || toolName === 'pico_switch_mode' || toolName === 'pico_load_skill') {
        return getPicoLifecycleState(manager);
    }

    const parsed = safeParseJson(rawResult);
    const isErr = typeof rawResult === 'string' && /^(?:Error\b|\[ERROR\])/i.test(rawResult.trim());
    const explicitFail = isErr || parsed?.ok === false;
    const isProjectSwitch = (toolName === 'ecad_open_project' || toolName === 'ecad_create_schematic') && !explicitFail;
    const projectKey =
        (isProjectSwitch
            ? normProjectKey(parsed?.project_root || parsed?.root_sch || parsed?.schematic || parsed?.pcb)
            : null) ?? getActiveProjectKey();

    if (isProjectSwitch && projectKey) {
        restoreLifecycleIfProjectChanged(manager, projectKey);
        return getPicoLifecycleState(manager);
    }

    const schOrder = getSchematicStage(manager.getActiveSchematicStage())?.order ?? 1;
    const pcbOrder = getPcbStage(manager.getActivePcbStage())?.order ?? 1;

    const setSch = (stage: SchematicStageId, reason: string, blockedReason: string | null = null) => {
        manager.applyLifecycleUpdate({
            mode: 'schematic',
            schematicStage: stage,
            source: 'system',
            reason,
            projectKey,
            blockedReason,
        });
        persistLifecycle(manager, projectKey);
    };

    const setPcb = (stage: PcbStageId, reason: string, blockedReason: string | null = null) => {
        manager.applyLifecycleUpdate({
            mode: 'pcb',
            pcbStage: stage,
            source: 'system',
            reason,
            projectKey,
            blockedReason,
        });
        persistLifecycle(manager, projectKey);
    };

    if (
        (toolName === 'write_file' || toolName === 'edit_file') &&
        typeof (args?.path || args?.file_path) === 'string' &&
        /(?:^|[\\/])(?:[^\\/]*\.)?kicad\.json$/i.test(String(args?.path || args?.file_path).trim())
    ) {
        const text = String(rawResult || '');
        if (text.includes('[KICAD.JSON LINT PASSED & COMPILED')) {
            setSch('stage_3_verify_erc', 'kicad.json compiled -> verify ERC & visual snip');
        } else if (text.includes('[KICAD.JSON LINTER REJECTED') || text.includes('[KICAD.JSON COMPILE FAILED')) {
            setSch('stage_2_compile_schematic', 'kicad.json lint/compile error', 'fix kicad.json linter errors');
        } else if (!explicitFail && (manager.getMode() !== 'schematic' || schOrder < 2)) {
            setSch('stage_2_compile_schematic', 'kicad.json updated');
        }
    } else if (toolName === 'ecad_create_schematic' && !explicitFail) {
        setSch('stage_1_ground_parts', 'schematic sheet created');
    } else if (toolName === 'ecad_lookup_library' && !explicitFail) {
        if (manager.getMode() !== 'pcb') {
            const verifyPassed =
                Array.isArray(args?.verify) &&
                args.verify.length > 0 &&
                parsed?.verify?.ok !== false &&
                parsed?.ok !== false;
            if (verifyPassed) {
                setSch('stage_2_compile_schematic', 'parts grounded & verified -> author kicad.json');
            } else if (manager.getMode() !== 'schematic' || schOrder <= 1) {
                setSch('stage_1_ground_parts', 'ecad_lookup_library grounded parts');
            }
        }
    } else if ((toolName === 'deep_web_search' || toolName === 'web_research') && !explicitFail) {
        if (manager.getMode() !== 'pcb' && schOrder <= 1) {
            setSch('stage_1_ground_parts', 'circuit architecture grounded -> write kicad.json');
        }
    } else if (
        (toolName === 'ecad_calculate_power_envelope' ||
            toolName === 'ecad_size_schematic_blocks' ||
            toolName === 'ecad_research_supporting_components' ||
            toolName === 'ecad_search_symbols' ||
            toolName === 'ecad_get_symbol_info') &&
        !explicitFail
    ) {
        if (manager.getMode() !== 'schematic' || schOrder <= 1) {
            setSch('stage_1_ground_parts', `${toolName} grounded parts`);
        }
    } else if (toolName === 'ecad_verify_schematic_parts' && !explicitFail) {
        if (parsed?.ok === true) {
            setSch('stage_2_compile_schematic', 'parts verified -> author kicad.json');
        } else if (manager.getMode() !== 'schematic' || schOrder <= 1) {
            setSch('stage_1_ground_parts', 'verifying symbols & footprints');
        }
    } else if (
        (toolName === 'ecad_plan_schematic_sheet' || toolName === 'ecad_plan_hierarchical_sheets') &&
        !explicitFail
    ) {
        setSch('stage_2_compile_schematic', 'sheet frames planned -> compile schematic');
    } else if (toolName === 'ecad_apply_schematic_plan' && !explicitFail) {
        setSch('stage_3_verify_erc', 'schematic compiled -> run lint & ERC');
    } else if (
        (toolName === 'ecad_manage_component' || toolName === 'ecad_manage_layout') &&
        !explicitFail
    ) {
        const act = String(args?.action || '').toLowerCase();
        if (!['fetch', 'batch_fetch', 'get', 'inspect', 'list_structure'].includes(act)) {
            if (manager.getMode() !== 'schematic' || schOrder < 3) {
                setSch('stage_2_compile_schematic', `${toolName} (${act}) updated schematic`);
            } else {
                setSch('stage_3_verify_erc', `${toolName} (${act}) updated schematic -> re-verify ERC`);
            }
        }
    } else if (
        (toolName === 'ecad_build_schematic_block' ||
            toolName === 'ecad_place_component' ||
            toolName === 'ecad_edit_component' ||
            toolName === 'ecad_connect_wire' ||
            toolName === 'ecad_edit_schematic_sexpr') &&
        !explicitFail
    ) {
        const wf = getSchematicWorkflowState(args?.file || args?.sch_path);
        const allBuilt = Boolean(wf && wf.allocatedBlocks.length > 0 && wf.allocatedBlocks.every((b) => b.built));
        if (allBuilt && toolName === 'ecad_build_schematic_block') {
            setSch('stage_3_verify_erc', 'all planned blocks built -> run ERC');
        } else if (manager.getMode() !== 'schematic' || schOrder < 3) {
            setSch('stage_2_compile_schematic', `${toolName} updated schematic`);
        }
    } else if (toolName === 'ecad_nets' && !explicitFail) {
        const act = String(args?.action || '').toLowerCase();
        const batchOps: any[] = Array.isArray(args?.operations) ? args.operations : [];
        const hasMutating = ['connect', 'rename_net', 'disconnect', 'attach_power'].includes(act)
            || (act === 'batch' && batchOps.some((o) => ['connect', 'rename_net', 'disconnect', 'attach_power'].includes(String(o?.action || '').toLowerCase())));
        if (hasMutating && manager.getMode() !== 'pcb') {
            if (manager.getMode() !== 'schematic' || schOrder < 3) {
                setSch('stage_2_compile_schematic', `net edit (${act})`);
            }
        } else if (act === 'verify_parity' && parsed?.parity_passed === false && manager.getMode() === 'pcb') {
            setPcb('stage_5_verification_drc_export', 'net parity failed', 'schematic-PCB net parity mismatch');
        }
    } else if (
        (toolName === 'ecad_optimize_schematic_labels' ||
            toolName === 'ecad_lint_and_repair_schematic' ||
            toolName === 'ecad_audit_hierarchical_sheets' ||
            toolName === 'ecad_verify_subcircuit_vectors' ||
            (toolName === 'ecad_snip_view' && manager.getMode() !== 'pcb')) &&
        !explicitFail
    ) {
        setSch('stage_3_verify_erc', `${toolName} verified`);
    } else if (toolName === 'ecad_run_erc' && !isErr) {
        const passed = Boolean(parsed?.passed && Number(parsed?.error_count ?? 0) === 0);
        if (manager.getMode() === 'pcb' && pcbOrder >= 4 && passed) {
            setPcb('stage_5_verification_drc_export', 'ERC re-verified (0 errors)');
        } else {
            setSch(
                'stage_3_verify_erc',
                passed ? 'ERC passed (0 errors)' : `ERC failed (${parsed?.error_count ?? '?'} errors)`,
                passed ? null : `${parsed?.error_count ?? 1} ERC error(s) remaining`
            );
        }
    } else if (toolName === 'ecad_edit_pcb' && !isErr) {
        const action = String(args?.action || '').toLowerCase();
        if (action === 'batch' && Array.isArray(parsed?.steps)) {
            for (const step of parsed.steps) {
                if (step && typeof step.action === 'string') {
                    syncPicoLifecycleFromTool(
                        'ecad_edit_pcb',
                        { pcb_path: args?.pcb_path, action: step.action },
                        JSON.stringify(step.result ?? { ok: step.ok }),
                        manager
                    );
                }
            }
            return getPicoLifecycleState(manager);
        }
        const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (action === 'auto_layout') {
            const unrouted =
                typeof data?.unrouted_nets_count === 'number'
                    ? data.unrouted_nets_count
                    : typeof data?.routing?.unrouted_nets_count === 'number'
                      ? data.routing.unrouted_nets_count
                      : typeof parsed?.unrouted_nets_count === 'number'
                        ? parsed.unrouted_nets_count
                        : !explicitFail
                          ? 0
                          : null;
            if (!explicitFail && (unrouted === 0 || unrouted === null)) {
                setPcb('stage_5_verification_drc_export', 'auto_layout complete -> verify silkscreen, 3D & DRC');
            } else {
                setPcb(
                    'stage_4_signal_routing',
                    'auto_layout ran',
                    unrouted && unrouted > 0 ? `${unrouted} unrouted net(s)` : 'auto_layout incomplete'
                );
            }
        } else if (['create_board', 'compute_optimal_board_size', 'set_board_size', 'set_copper_layers', 'set_design_rules'].includes(action)) {
            if (manager.getMode() !== 'pcb' || pcbOrder <= 1) {
                setPcb('stage_1_board_sync_dfm', `board setup (${action})`);
            }
        } else if (action === 'sync_from_schematic') {
            const oob = Number(data?.out_of_board_count ?? 0);
            if (!explicitFail && oob === 0) {
                setPcb('stage_2_floorplan_placement', 'netlist synced -> place footprints');
            } else {
                setPcb('stage_1_board_sync_dfm', 'sync blocked', `${oob} out-of-board or sync error`);
            }
        } else if (['check_courtyards', 'inspect_spatial_map', 'inspect_layer_items', 'check_silkscreen'].includes(action)) {
            const oob = Number(data?.out_of_board_count ?? 0);
            const collisions = Number(data?.collision_count ?? data?.overlap_count ?? 0);
            const clean = !explicitFail && oob === 0 && collisions === 0;
            if (manager.getMode() === 'pcb' && pcbOrder >= 4 && clean) {
                setPcb('stage_5_verification_drc_export', `${action} verified clean`);
            } else if (clean && pcbOrder < 3) {
                setPcb('stage_3_power_return_planes', 'courtyards clean -> pour planes');
            } else if (!clean) {
                setPcb(
                    pcbOrder >= 4 ? 'stage_5_verification_drc_export' : 'stage_2_floorplan_placement',
                    `${action} found issues`,
                    `collisions=${collisions}, oob=${oob}`
                );
            }
        } else if (['auto_place_board', 'apply_placement_plan', 'place_footprint', 'move_rotate_footprint'].includes(action)) {
            const oob = Number(data?.out_of_board_count ?? 0);
            const collisions = Number(data?.collision_count ?? data?.overlap_count ?? 0);
            const unplaced = Array.isArray(data?.unplaced_refs) ? data.unplaced_refs.length : 0;
            const clean = !explicitFail && oob === 0 && collisions === 0 && unplaced === 0;
            if (clean && ['auto_place_board', 'apply_placement_plan'].includes(action)) {
                setPcb('stage_3_power_return_planes', 'placement clean -> pour planes');
            } else if (manager.getMode() !== 'pcb' || pcbOrder <= 2 || !clean) {
                setPcb(
                    'stage_2_floorplan_placement',
                    `${action} ran`,
                    clean ? null : `collisions=${collisions}, oob=${oob}, unplaced=${unplaced}`
                );
            }
        } else if (['add_zone', 'add_keepout_zone', 'fill_zones', 'pour_empty_space_gnd_flood'].includes(action) && !explicitFail) {
            if (manager.getMode() !== 'pcb' || pcbOrder <= 3) {
                setPcb('stage_4_signal_routing', 'planes poured -> route signals');
            }
        } else if (['autoroute', 'route_net', 'route_trace', 'add_via'].includes(action)) {
            const unrouted =
                typeof parsed?.unrouted_nets_count === 'number'
                    ? parsed.unrouted_nets_count
                    : typeof parsed?.unconnected_count === 'number'
                      ? parsed.unconnected_count
                      : parsed?.applied === true && parsed?.ok === true
                        ? 0
                        : null;
            if (unrouted === 0 && !explicitFail) {
                setPcb('stage_5_verification_drc_export', '100% routed -> silkscreen, 3D & DRC');
            } else {
                setPcb(
                    'stage_4_signal_routing',
                    `${action} ran`,
                    unrouted && unrouted > 0 ? `${unrouted} unrouted net(s)` : null
                );
            }
        } else if (
            [
                'place_silkscreen_refs',
                'add_board_silkscreen',
                'add_board_text',
                'edit_board_text',
                'delete_board_text',
                'lint_silkscreen',
                'auto_silkscreen_and_3d_audit',
                'export_fastfab_bundle',
                'audit_evidence',
                'render_layer_snapshots',
            ].includes(action) &&
            !explicitFail
        ) {
            setPcb('stage_5_verification_drc_export', `${action} completed`);
        }
    } else if (toolName === 'ecad_run_drc' && !isErr) {
        const errCnt = Number(parsed?.error_count ?? 0);
        const unrouted = typeof parsed?.unroutedNetsCount === 'number' ? parsed.unroutedNetsCount : 0;
        const passed = Boolean(parsed?.passed && errCnt === 0 && unrouted === 0);
        const pcbPath = String(args?.pcb_path || projectKey || '');
        if (pcbPath) {
            recordPcbAction(pcbPath, 'ecad_run_drc');
            recordPcbDrcResult(pcbPath, passed, errCnt, unrouted);
        }
        setPcb(
            'stage_5_verification_drc_export',
            passed ? 'DRC passed (0 errors)' : `DRC failed (${errCnt} errors, ${unrouted} unrouted)`,
            passed ? null : `${errCnt} DRC error(s), ${unrouted} unrouted`
        );
    } else if (toolName === 'ecad_export' && !explicitFail) {
        const targetList: string[] = Array.isArray(args?.targets) && args.targets.length > 0
            ? args.targets.map((t: any) => String(t).toLowerCase())
            : [String(args?.target || '').toLowerCase()].filter(Boolean);
        const pcbArtifacts = targetList.filter((t) => ['gerbers', 'drill', 'bom_csv', 'pos_csv', 'pcb_glb', 'pcb_svg', 'step'].includes(t));
        if (pcbArtifacts.length > 0) {
            setPcb('stage_5_verification_drc_export', `exported ${pcbArtifacts.join(', ')}`);
        }
    }

    return getPicoLifecycleState(manager);
}
