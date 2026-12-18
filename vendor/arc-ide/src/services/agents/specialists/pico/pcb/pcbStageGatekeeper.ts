/**
 * pcbStageGatekeeper.ts — Deterministic Stage Gatekeeper & Back-Propagation Tracker for PICO PCB Pipeline.
 *
 * Tracks per-board engineering state across PCB Stages 1 -> 5:
 *   Stage 1: Board outline, layer stackup, DFM rules & strictly in-bounds netlist sync
 *   Stage 2: Corpus-calibrated auto_place_board, zero out-of-board parts, 0 courtyard collisions, 2D check
 *   Stage 3: Continuous GND return plane pour, IPC-2152 power widths, thermal/stitching vias
 *   Stage 4: Embedded Rust FastRoute autoroute + critical trace routing (with back-prop to Stage 2 if congested)
 *   Stage 5: Silkscreen/logo/branding, Layer-by-Layer 2D + Mandatory 3D (top/iso/bottom) snip checks, DRC 0 errors, Export
 */

import type { PcbStageId } from './pcbStages';

export interface PcbBoardProgress {
    pcbPath: string;
    boardCreatedOrSized: boolean;
    boardSynced: boolean;
    autoPlaced: boolean;
    outOfBoardCount: number;
    courtyardChecked: boolean;
    courtyardClean: boolean;
    planesFilled: boolean;
    routedAttempted: boolean;
    unroutedCount: number | null;
    silkscreenAdded: boolean;
    silkRefsPlaced: boolean;
    collisionCount: number;
    unplacedCount: number;
    eleganceScore: number | null;
    eleganceFindings: string[];
    visualViewsChecked: Set<string>;
    drcRan: boolean;
    drcPassed: boolean;
    drcErrors: number;
    netParityChecked: boolean;
    netParityPassed: boolean;
    netParityMismatches: number;
    backpropHint: string | null;
    updatedAt: number;
}

export interface PcbStageReadiness {
    ready: boolean;
    target_stage: PcbStageId;
    completed_gates: string[];
    missing_prerequisites: string[];
    visual_3d_views_checked: string[];
    visual_2d_views_checked: string[];
    backprop_hint: string | null;
    recommended_action: string | null;
}

const progressByPcb = new Map<string, PcbBoardProgress>();

function normKey(p?: string | null): string {
    return (p || '__active_pcb__').trim().replace(/\\/g, '/').toLowerCase();
}

function getOrCreate(pcbPath?: string | null): PcbBoardProgress {
    const key = normKey(pcbPath);
    let rec = progressByPcb.get(key);
    if (!rec) {
        rec = {
            pcbPath: pcbPath || '__active_pcb__',
            boardCreatedOrSized: false,
            boardSynced: false,
            autoPlaced: false,
            outOfBoardCount: 0,
            courtyardChecked: false,
            courtyardClean: false,
            planesFilled: false,
            routedAttempted: false,
            unroutedCount: null,
            silkscreenAdded: false,
            silkRefsPlaced: false,
            collisionCount: 0,
            unplacedCount: 0,
            eleganceScore: null,
            eleganceFindings: [],
            visualViewsChecked: new Set<string>(),
            drcRan: false,
            drcPassed: false,
            drcErrors: 0,
            netParityChecked: false,
            netParityPassed: false,
            netParityMismatches: 0,
            backpropHint: null,
            updatedAt: Date.now(),
        };
        progressByPcb.set(key, rec);
    }
    return rec;
}

export function getPcbBoardProgress(pcbPath?: string | null): PcbBoardProgress | null {
    if (!pcbPath) return null;
    return progressByPcb.get(normKey(pcbPath)) ?? null;
}

export function recordPcbAction(pcbPath: string | undefined, action: string, rawOutput?: string): void {
    if (!pcbPath || !action) return;
    const rec = getOrCreate(pcbPath);
    rec.updatedAt = Date.now();

    let parsed: any = null;
    if (rawOutput && rawOutput.trim().startsWith('{')) {
        try {
            parsed = JSON.parse(rawOutput);
        } catch {}
    }

    switch (action) {
        case 'create_board':
        case 'compute_optimal_board_size':
        case 'set_board_size':
        case 'set_copper_layers':
        case 'set_design_rules':
            rec.boardCreatedOrSized = true;
            break;

        case 'sync_from_schematic':
            rec.boardCreatedOrSized = true;
            if (!parsed || parsed.ok !== false) {
                rec.boardSynced = true;
                rec.outOfBoardCount = Number(parsed?.out_of_board_count ?? 0);
            }
            break;

        case 'auto_place_board':
        case 'apply_placement_plan': {
            const payload = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
            const oob = Number(
                payload?.out_of_board_count ??
                    (Array.isArray(payload?.out_of_board_refs) ? payload.out_of_board_refs.length : 0)
            );
            const collisions = Number(payload?.collision_count ?? payload?.overlap_count ?? 0);
            const unplaced = Array.isArray(payload?.unplaced_refs) ? payload.unplaced_refs.length : 0;
            rec.outOfBoardCount = Number.isFinite(oob) ? oob : 0;
            rec.collisionCount = Number.isFinite(collisions) ? collisions : 0;
            rec.unplacedCount = unplaced;
            if (typeof payload?.elegance_score === 'number' && Number.isFinite(payload.elegance_score)) {
                rec.eleganceScore = payload.elegance_score;
            }
            if (Array.isArray(payload?.elegance_findings)) {
                rec.eleganceFindings = payload.elegance_findings.map(String).slice(0, 8);
            }
            rec.courtyardChecked = true;
            const clean = (!parsed || parsed.ok !== false) && rec.outOfBoardCount === 0 && rec.collisionCount === 0 && rec.unplacedCount === 0;
            rec.autoPlaced = clean || Boolean(payload?.applied);
            rec.courtyardClean = clean;
            if (!clean) {
                const recArea = typeof payload?.recommended_min_board_area_mm2 === 'number'
                    ? ` Recommended min board area: ${payload.recommended_min_board_area_mm2} mm^2.`
                    : '';
                rec.backpropHint = `STAGE 2 PLACEMENT INCOMPLETE: collisions=${rec.collisionCount}, unplaced=${rec.unplacedCount}, oob=${rec.outOfBoardCount}.${recArea} Increase board size or enable double_sided and re-run auto_place_board.`;
            } else {
                rec.backpropHint = null;
            }
            rec.drcPassed = false;
            break;
        }

        case 'place_footprint':
        case 'move_rotate_footprint':
            rec.drcPassed = false;
            break;

        case 'check_courtyards': {
            const payload = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
            rec.courtyardChecked = true;
            const collisions = Number(payload?.overlap_count ?? payload?.collision_count ?? payload?.overlaps?.length ?? 0);
            const oob = Number(payload?.out_of_board_count ?? payload?.out_of_board_refs?.length ?? 0);
            rec.collisionCount = collisions;
            rec.outOfBoardCount = oob;
            rec.courtyardClean = collisions === 0 && oob === 0;
            break;
        }

        case 'add_keepout_zone':
            break;

        case 'add_zone':
        case 'pour_empty_space_gnd_flood':
        case 'fill_zones':
            if (!parsed || parsed.ok !== false) {
                rec.planesFilled = true;
            }
            break;

        case 'autoroute':
        case 'route_net':
        case 'route_trace': {
            rec.routedAttempted = true;
            const unrouted =
                typeof parsed?.unrouted_nets_count === 'number'
                    ? parsed.unrouted_nets_count
                    : typeof parsed?.unconnected_count === 'number'
                      ? parsed.unconnected_count
                      : parsed?.applied === true && parsed?.ok === true
                        ? 0
                        : null;
            if (unrouted !== null) {
                rec.unroutedCount = unrouted;
            }
            if (typeof parsed?.backprop_hint === 'string' && parsed.backprop_hint.length > 0) {
                rec.backpropHint = parsed.backprop_hint;
            } else if (rec.unroutedCount === 0) {
                rec.backpropHint = null;
            }
            rec.drcPassed = false;
            break;
        }

        case 'place_silkscreen_refs':
            if (!parsed || parsed.ok !== false) {
                rec.silkRefsPlaced = true;
            }
            break;

        case 'auto_silkscreen_and_3d_audit':
        case 'add_board_silkscreen':
            if (!parsed || parsed.ok !== false) {
                rec.silkscreenAdded = true;
            }
            break;

        case 'gloss_routes':
        case 'chamfer_traces':
        case 'add_teardrops':
            rec.drcPassed = false;
            break;

        case 'semantic_verify_board': {
            const sum = parsed?.summary && typeof parsed.summary === 'object' ? parsed.summary : parsed;
            const unrouted = typeof sum?.unrouted_airwires === 'number' ? sum.unrouted_airwires : null;
            if (unrouted !== null) rec.unroutedCount = unrouted;
            const ok = Boolean(parsed?.ok);
            if (!ok && Array.isArray(parsed?.remediation) && parsed.remediation.length > 0) {
                rec.backpropHint = `SEMANTIC_VERIFY FAIL: ${parsed.remediation.join(' ')}`;
            } else if (ok) {
                rec.backpropHint = null;
            }
            break;
        }

        default:
            break;
    }
}

export function recordPcbVisualCheck(pcbPath: string | undefined, viewKey: string): void {
    const rec = getOrCreate(pcbPath);
    rec.visualViewsChecked.add(viewKey);
    rec.updatedAt = Date.now();
}

export function recordPcbNetParity(
    pcbPath: string | undefined,
    passed: boolean,
    mismatchCount: number,
    unroutedCount?: number
): void {
    if (!pcbPath) return;
    const rec = getOrCreate(pcbPath);
    rec.netParityChecked = true;
    rec.netParityPassed = passed && mismatchCount === 0 && (unroutedCount ?? 0) === 0;
    rec.netParityMismatches = mismatchCount;
    if (typeof unroutedCount === 'number') rec.unroutedCount = unroutedCount;
    if (!rec.netParityPassed) {
        rec.backpropHint = `NET PARITY FAIL: ${mismatchCount} pin-net mismatch(es), ${unroutedCount ?? 0} unrouted net(s). Inspect with ecad_nets({ action: "verify_parity" }) and re-sync/re-route.`;
    }
    rec.updatedAt = Date.now();
}

export function recordPcbDrcResult(
    pcbPath: string | undefined,
    passed: boolean,
    errorCount: number,
    unroutedCount?: number
): void {
    if (!pcbPath) return;
    const rec = getOrCreate(pcbPath);
    rec.drcRan = true;
    rec.drcPassed = passed && errorCount === 0;
    rec.drcErrors = errorCount;
    if (typeof unroutedCount === 'number') {
        rec.unroutedCount = unroutedCount;
        if (unroutedCount > 0) {
            rec.backpropHint = `BACKPROP -> Stage 2/4: ${unroutedCount} unconnected net(s) remain. Inspect congestion via ecad_snip_view, relax placement or increase board size/layers, and re-run autoroute.`;
        }
    }
    rec.updatedAt = Date.now();
}

export function evaluatePcbStageTransition(
    targetStage: PcbStageId,
    pcbPath?: string | null
): PcbStageReadiness {
    const rec = getOrCreate(pcbPath);
    const completed: string[] = [];
    const missing: string[] = [];

    if (rec.boardCreatedOrSized) completed.push('board_outline_and_dfm');
    if (rec.boardSynced) completed.push('netlist_synced_in_bounds');
    if (rec.autoPlaced) completed.push('auto_placement_applied');
    if (rec.courtyardClean && rec.outOfBoardCount === 0) completed.push('zero_oob_and_courtyard_clean');
    if (rec.planesFilled) completed.push('power_gnd_planes_filled');
    if (rec.routedAttempted && rec.unroutedCount === 0) completed.push('100pct_nets_routed');
    if (rec.silkscreenAdded) completed.push('silkscreen_branding_added');
    if (rec.drcPassed) completed.push('drc_passed_0_errors');
    if (rec.netParityPassed) completed.push('schematic_pcb_net_parity_pass');

    const views = Array.from(rec.visualViewsChecked);
    const views3d = views.filter((v) => v.startsWith('pcb_3d'));
    const views2d = views.filter((v) => v.startsWith('pcb_2d'));

    let recommended: string | null = null;
    if (targetStage === 'stage_2_floorplan_placement') {
        if (!rec.boardSynced && !rec.boardCreatedOrSized) {
            missing.push('Stage 1 board outline & sync_from_schematic not yet recorded (or open an existing .kicad_pcb).');
            recommended = 'Run sync_from_schematic (or verify Edge.Cuts on uploaded PCB), then call auto_place_board.';
        }
    } else if (targetStage === 'stage_3_power_return_planes') {
        if (rec.outOfBoardCount > 0) {
            missing.push(`${rec.outOfBoardCount} footprint(s) lie outside Edge.Cuts!`);
            recommended = 'Re-run auto_place_board or increase board dimensions before pouring planes.';
        } else if (rec.unplacedCount > 0) {
            missing.push(`${rec.unplacedCount} component(s) could not fit without overlapping in Stage 2.`);
            recommended = rec.backpropHint || 'Increase board size or enable double_sided, then re-run auto_place_board.';
        } else if (!rec.courtyardClean && rec.courtyardChecked) {
            missing.push(`Courtyard collisions (${rec.collisionCount}) detected in Stage 2.`);
            recommended = 'Resolve overlaps via auto_place_board or move_rotate_footprint, then run check_courtyards.';
        }
    } else if (targetStage === 'stage_4_signal_routing') {
        if (!rec.planesFilled) {
            missing.push('GND/power copper zones not poured yet (recommended before signal routing).');
            recommended = 'Add GND zone on B.Cu / In1.Cu and call fill_zones, then run autoroute.';
        }
    } else if (targetStage === 'stage_5_verification_drc_export') {
        if (rec.unroutedCount !== null && rec.unroutedCount > 0) {
            missing.push(`${rec.unroutedCount} unrouted net(s) remain after Stage 4 routing.`);
            recommended =
                rec.backpropHint ||
                'Back-propagate to Stage 2 (auto_place_board with double_sided or wider board) or route remaining tracks manually.';
        }
    }

    return {
        ready: missing.length === 0,
        target_stage: targetStage,
        completed_gates: completed,
        missing_prerequisites: missing,
        visual_3d_views_checked: views3d,
        visual_2d_views_checked: views2d,
        backprop_hint: rec.backpropHint,
        recommended_action: recommended,
    };
}

export function formatPcbGatekeeperChecklist(pcbPath?: string | null): string {
    if (!pcbPath) return '';
    const rec = progressByPcb.get(normKey(pcbPath));
    if (!rec) return '';
    const mark = (ok: boolean) => (ok ? 'PASS' : 'PENDING');
    const views3d = Array.from(rec.visualViewsChecked).filter((v) => v.startsWith('pcb_3d'));
    const has3dAll =
        views3d.includes('pcb_3d_top') &&
        views3d.includes('pcb_3d_iso') &&
        views3d.includes('pcb_3d_bottom');
    const unroutedStr = rec.unroutedCount === null ? 'UNKNOWN' : `${rec.unroutedCount}`;
    return (
        `  pcb_gatekeeper: [S1_Sync:${mark(rec.boardSynced)} | S2_Place:${mark(rec.autoPlaced && rec.outOfBoardCount === 0)} (oob=${rec.outOfBoardCount}) | ` +
        `S3_Planes:${mark(rec.planesFilled)} | S4_Route:${mark(rec.unroutedCount === 0)} (unrouted=${unroutedStr}) | ` +
        `S5_Silk:${mark(rec.silkscreenAdded)} | S5_3D_Views:${has3dAll ? 'PASS' : views3d.join(',') || 'NONE'} | S5_NetParity:${rec.netParityChecked ? mark(rec.netParityPassed) : 'PENDING'} | S5_DRC:${mark(rec.drcPassed)}]` +
        (rec.backpropHint ? `
  pcb_backprop_hint: ${rec.backpropHint}` : '')
    );
}
