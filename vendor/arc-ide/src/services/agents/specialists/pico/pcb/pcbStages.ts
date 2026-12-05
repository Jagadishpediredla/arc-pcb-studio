/**
 * pcbStages.ts — Structured 5-Stage PCB Design & Verification Lifecycle
 *
 * Calibrated against 47 production KiCad boards (35-board ARC corpus + 12 real GitHub ESP32/RP2040/STM32 boards).
 * Every stage declares scoped required tools, allowed actions, exitGate, nextStage, and optional backpropTarget.
 */

export type PcbStageId =
    | 'stage_1_board_sync_dfm'
    | 'stage_2_floorplan_placement'
    | 'stage_3_power_return_planes'
    | 'stage_4_signal_routing'
    | 'stage_5_verification_drc_export';

export interface PcbStageDefinition {
    id: PcbStageId;
    order: 1 | 2 | 3 | 4 | 5;
    name: string;
    description: string;
    docPath: string;
    requiredTools: string[];
    allowedActions: string[];
    lintRules: string[];
    linters: string[];
    verificationGates: string[];
    corpusPriors: string[];
    exitGate: string;
    nextStage: PcbStageId | 'complete';
    backpropTarget?: PcbStageId;
}

export const PCB_STAGES: Record<PcbStageId, PcbStageDefinition> = {
    stage_1_board_sync_dfm: {
        id: 'stage_1_board_sync_dfm',
        order: 1,
        name: 'Stage 1: Board Setup, Footprints & In-Bounds Netlist Sync',
        description:
            'Define closed Edge.Cuts outline, select 2L/4L/6L stackup & JLCPCB/PCBWay DFM profile, verify every component footprint, and sync all footprints strictly inside the board boundary.',
        docPath: 'docs/pico_pcb/STAGE_1_BOARD_SYNC_DFM.md',
        requiredTools: ['ecad_lookup_library', 'ecad_edit_pcb', 'ecad_get_summary', 'ecad_nets'],
        allowedActions: [
            'batch',
            'auto_layout',
            'create_board',
            'set_board_size',
            'set_copper_layers',
            'set_design_rules', 'set_layer_constraints',
            'sync_from_schematic',
            'compute_optimal_board_size', 'inspect_pcb_ast_context', 'get_stackup',
            'lint_board', 'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json',
        ],
        lintRules: ['LINT_001', 'LINT_002', 'LINT_003', 'LINT_014'],
        linters: [
            'dfm_profile_linter: clearance, min trace/space (>=0.127mm), and drill/annular ring (>=0.125mm)',
            'board_stackup_verifier: 2L (<=150p), 4L (>150p / USB-HS / RF), 6L (BGA <=0.8mm / LVDS)',
            'netlist_parity_linter: 100% component & pin correspondence; 0 out-of-board footprints after sync',
        ],
        verificationGates: [
            'Closed Edge.Cuts outline perimeter defined in .kicad_pcb',
            'sync_from_schematic passed pre-sync ERC gate with 0 missing footprints and out_of_board_count == 0',
        ],
        corpusPriors: [
            'Median SMD ratio: 73.7%; 100% of production boards keep every footprint strictly inside Edge.Cuts',
            'Pin-1 THT footprints re-centered to geometric pad-envelope midpoint',
        ],
        exitGate: 'Closed Edge.Cuts + DFM rules configured + sync_from_schematic succeeded with 0 missing footprints & 0 out-of-board parts.',
        nextStage: 'stage_2_floorplan_placement',
    },

    stage_2_floorplan_placement: {
        id: 'stage_2_floorplan_placement',
        order: 2,
        name: 'Stage 2: Semantic Floorplanning & Corpus-Calibrated Auto-Placement',
        description:
            'Run Rust auto_place_board (side_mode: auto/top_only/double_sided + explicit edge/side constraints), keep connectors & RF/ESP32 modules at perimeter edges, center non-RF MCU, align LEDs & buttons cleanly, pin decoupling caps <=2.5mm, verify 0 OBB collisions and inspect 2D placement via ecad_snip_view.',
        docPath: 'docs/pico_pcb/STAGE_2_FLOORPLAN_PLACEMENT.md',
        requiredTools: ['ecad_edit_pcb', 'ecad_snip_view', 'ecad_nets', 'ecad_visualize'],
        allowedActions: [
            'batch',
            'auto_place_board',
            'apply_placement_plan',
            'place_footprint',
            'move_rotate_footprint',
            'nudge_footprint',
            'align_footprints',
            'flip_footprint',
            'transform_components',
            'set_board_size',
            'check_courtyards',
            'lint_board',
            'auto_repair_board',
            'inspect_pcb_ast_context',
            'inspect_layer_items',
            'summarize_board_sections',
            'inspect_spatial_map',
            'shrink_board_outline',
            'run_pcb_script',
            'semantic_verify_board', 'decompile_pcb_json', 'sync_pcb_json',
        ],
        lintRules: ['LINT_003', 'LINT_004', 'LINT_005', 'LINT_010', 'LINT_011'],
        linters: [
            'courtyard_overlap_linter (LINT_004): 2D OBB SAT check with >=0.35mm gap + dual-side THT exclusion',
            'decoupling_proximity_linter: Tier-1 caps <=2.5mm from IC VDD/GND pins (never board center)',
            'keepout_edge_linter (LINT_005/011): RF/ESP32 at edge (~1.85mm) with outward antenna keepout; 0 out-of-board parts',
        ],
        verificationGates: [
            'auto_place_board + check_courtyards report 0 courtyard collisions, 0 inward-facing connectors/ports, and out_of_board_count == 0',
            '2D placement visually confirmed via ecad_snip_view({ mode: "board", view: "pcb_2d", side: "top" })',
        ],
        corpusPriors: [
            '47-board corpus: 96-100% cardinal rotations (0/90/180/270 deg); connectors 1.4-4.8mm from edge; RF/ESP32 ~1.85mm from edge',
            'Double-sided B.Cu = 84.5% low-profile SMD passives under top ICs when board density > 55%',
        ],
        exitGate: 'out_of_board_count == 0, check_courtyards == 0 overlaps, symmetrical grid alignment verified via 2D ecad_snip_view.',
        nextStage: 'stage_3_power_return_planes',
        backpropTarget: 'stage_1_board_sync_dfm',
    },

    stage_3_power_return_planes: {
        id: 'stage_3_power_return_planes',
        order: 3,
        name: 'Stage 3: Power Distribution & Ground Return Planes',
        description:
            'Pour unbroken ground reference plane clipped around RF/HV keepout zones, size power conductors per IPC-2152 (>=0.50mm logic / >=0.85mm high-current), and place targeted thermal/stitching vias only where needed.',
        docPath: 'docs/pico_pcb/STAGE_3_POWER_RETURN_PLANES.md',
        requiredTools: ['ecad_edit_pcb', 'ecad_snip_view'],
        allowedActions: ['batch', 'add_zone', 'add_keepout_zone', 'fill_zones', 'pour_empty_space_gnd_flood', 'add_via', 'route_trace', 'route_net', 'chamfer_traces', 'set_layer_constraints', 'lint_board', 'inspect_pcb_ast_context', 'inspect_layer_items', 'get_ratsnest', 'query_traces', 'delete_traces', 'summarize_net_copper', 'summarize_vias', 'get_stackup'],
        lintRules: ['LINT_008', 'LINT_009', 'LINT_011', 'LINT_013'],
        linters: [
            'copper_pour_island_linter: unbroken GND reference without high-speed return splits',
            'via_annular_ring_linter (LINT_008): annular ring >=0.125mm, N_vias >= ceil(I_peak / 1.5A)',
            'power_width_ipc2152_linter (LINT_009): power rails >=0.50mm logic / >=0.85mm high-current',
        ],
        verificationGates: [
            'GND zones filled on B.Cu (2L) or In1.Cu (4L/6L) and clipped cleanly around RF antenna keepouts',
            '0 LINT_008 annular-ring or LINT_009 power-necking errors',
        ],
        corpusPriors: [
            'Corpus median via: 0.30/0.60mm (2L/4L), 0.20/0.45mm (6L BGA); 1.58 vias/component',
        ],
        exitGate: 'GND/power planes added & filled, targeted stitching/thermal vias placed as needed, 0 power/via lint errors.',
        nextStage: 'stage_4_signal_routing',
        backpropTarget: 'stage_2_floorplan_placement',
    },

    stage_4_signal_routing: {
        id: 'stage_4_signal_routing',
        order: 4,
        name: 'Stage 4: Autorouting, High-Speed Signals & Congestion Back-Propagation',
        description:
            'Route critical clocks/differential pairs first, execute embedded in-process Rust FastRoute autorouter (multi-start parallel optimizer + diff-pairs/length-tuning), verify trace widths/vias/clearances, re-fill zones, and back-propagate to Stage 2 placement if unrouted nets or severe congestion persist.',
        docPath: 'docs/pico_pcb/STAGE_4_SIGNAL_ROUTING.md',
        requiredTools: ['ecad_edit_pcb', 'ecad_snip_view', 'ecad_nets'],
        allowedActions: ['batch', 'route_trace', 'route_net', 'route_diff_pair', 'autoroute', 'chamfer_traces', 'gloss_routes', 'add_teardrops', 'add_via', 'fill_zones', 'lint_board', 'auto_repair_board', 'inspect_pcb_ast_context', 'inspect_layer_items', 'semantic_verify_board', 'edit_pcb_sexpr', 'get_ratsnest', 'query_traces', 'delete_traces', 'check_clearance', 'summarize_net_copper', 'summarize_vias', 'summarize_board_sections', 'inspect_spatial_map', 'run_pcb_script', 'get_stackup', 'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json', 'lamina_check', 'lamina_review'],
        lintRules: ['LINT_006', 'LINT_007', 'LINT_010', 'LINT_014', 'LINT_015', 'LINT_016'],
        linters: [
            'chamfer_90deg_linter (LINT_015): STRICT 0% 90-deg trace bends & 0 acute acid traps (all L-bends 45-deg chamfered)',
            'clearance_short_linter (LINT_006): net-to-net spacing >= DFM clearance floor',
            'endpoint_snap_linter (LINT_010/014): degree-1 trace ends within <=0.02mm of pad/via center',
        ],
        verificationGates: [
            '100% net completion (unrouted_nets_count == 0) via autoroute + chamfer_traces + fill_zones',
            'Zero 90-deg corners & zero acute traps (remaining_90_deg_corners == 0, remaining_acute_corners == 0)',
            'Layer-by-layer 2D routing audit via ecad_snip_view (F.Cu & B.Cu) with 0 shorts, 0 90-deg bends, or acute corners',
        ],
        corpusPriors: [
            'Outer-layer wirelength split: 58.2% F.Cu / 41.8% B.Cu; median signal track 0.25mm, power 0.50mm',
        ],
        exitGate: 'unrouted_nets_count == 0, fill_zones refreshed after routing, 0 short/clearance lint errors (else back-propagate to Stage 2).',
        nextStage: 'stage_5_verification_drc_export',
        backpropTarget: 'stage_2_floorplan_placement',
    },

    stage_5_verification_drc_export: {
        id: 'stage_5_verification_drc_export',
        order: 5,
        name: 'Stage 5: Silkscreen Branding, 2D/3D Visual Inspection, DRC & Export',
        description:
            'Add crisp board title/revision/pin silkscreen via add_board_silkscreen, inspect 2D layers + mandatory 3D multi-angle views (top, iso, bottom) via ecad_snip_view, pass official kicad-cli DRC with 0 errors & 0 unrouted nets, and export manufacturing Gerbers/Drill/BOM/CPL/STEP.',
        docPath: 'docs/pico_pcb/STAGE_5_VERIFICATION_DRC_EXPORT.md',
        requiredTools: ['ecad_run_drc', 'ecad_nets', 'ecad_edit_pcb', 'ecad_export', 'ecad_snip_view', 'ecad_visualize'],
        allowedActions: [
            'batch',
            'place_silkscreen_refs',
            'add_board_silkscreen', 'add_board_text', 'edit_board_text', 'delete_board_text', 'inspect_layer_items',
            'auto_silkscreen_and_3d_audit', 'inspect_pcb_ast_context', 'edit_pcb_sexpr', 'semantic_verify_board', 'chamfer_traces', 'gloss_routes', 'add_teardrops',
            'lint_board',
            'evaluate_stage_gate',
            'auto_repair_board',
            'render_layer_snapshots',
            'export_fastfab_bundle',
            'audit_evidence',
            'summarize_net_copper',
            'summarize_vias',
            'summarize_board_sections',
            'inspect_spatial_map',
            'shrink_board_outline',
            'run_pcb_script',
            'get_stackup',
            'backannotate_footprints', 'get_ratsnest', 'query_traces', 'check_clearance', 'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json', 'lamina_check', 'lamina_review',
        ],
        lintRules: [
            'LINT_001', 'LINT_002', 'LINT_003', 'LINT_004', 'LINT_005',
            'LINT_006', 'LINT_007', 'LINT_008', 'LINT_009', 'LINT_010',
            'LINT_011', 'LINT_012', 'LINT_013', 'LINT_014', 'LINT_015', 'LINT_016',
        ],
        linters: [
            'kicad_drc_hard_gate: official kicad-cli DRC 0 errors, 0 unconnected items, schematic parity PASS',
            'silk_and_mirror_linter (LINT_012/013): B.SilkS mirrored, 0 silk over exposed pads, >=0.85mm font',
            'evidence_integrity_guard: activeBoardHash match, immutable constitution, zero fake PASS claims',
        ],
        verificationGates: [
            'Board title/rev/pin silkscreen placed cleanly via add_board_silkscreen (0 silk over pads)',
            'Mandatory 3D visual checks completed: ecad_snip_view pcb_3d top, iso, and bottom views',
            'ecad_run_drc == PASS (0 errors, 0 unconnected nets) + 14-rule AST linter 0 errors',
            'Manufacturing artifacts (Gerbers, Drill, BOM, CPL, STEP/FastFab) exported on user request',
        ],
        corpusPriors: [
            'Silkscreen median height 1.00mm (0.85mm floor), 0.15mm stroke, B.SilkS auto-mirrored',
        ],
        exitGate: 'Silkscreen added + 3D top/iso/bottom visually verified via ecad_snip_view + ecad_run_drc PASS (0 errors, 0 unrouted nets).',
        nextStage: 'complete',
        backpropTarget: 'stage_2_floorplan_placement',
    },
};

export const PCB_STAGE_ORDER: readonly PcbStageId[] = [
    'stage_1_board_sync_dfm',
    'stage_2_floorplan_placement',
    'stage_3_power_return_planes',
    'stage_4_signal_routing',
    'stage_5_verification_drc_export',
] as const;

export function listPcbStages(): PcbStageDefinition[] {
    return PCB_STAGE_ORDER.map((id) => PCB_STAGES[id]);
}

export function getPcbStage(stageId: PcbStageId): PcbStageDefinition | undefined {
    return PCB_STAGES[stageId];
}
