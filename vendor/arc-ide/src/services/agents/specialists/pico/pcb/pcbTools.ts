/**
 * pcbTools.ts — Dedicated Tool Definitions for PCB Design & Layout System.
 * Powered by KiCad bundled Python `pcbnew`, official `kicad-cli`, and ARC native Rust PCB engine.
 */

import { ToolDefinition } from '../../../types';
import { getPcbStage, PcbStageId } from './pcbStages';

export const PCB_EDIT_ACTIONS = [
    'batch',
    'create_board',
    'sync_from_schematic',
    'compute_optimal_board_size',
    'set_board_size',
    'set_copper_layers',
    'set_layer_constraints',
    'place_footprint',
    'move_rotate_footprint',
    'nudge_footprint',
    'align_footprints',
    'flip_footprint',
    'auto_place_board',
    'apply_placement_plan',
    'route_trace',
    'route_net',
    'route_diff_pair',
    'autoroute',
    'chamfer_traces',
    'gloss_routes',
    'add_teardrops',
    'add_via',
    'add_zone',
    'add_keepout_zone',
    'fill_zones',
    'pour_empty_space_gnd_flood',
    'query_traces',
    'delete_traces',
    'get_ratsnest',
    'check_clearance',
    'place_silkscreen_refs',
    'add_board_silkscreen',
    'add_board_text',
    'edit_board_text',
    'delete_board_text',
    'inspect_layer_items',
    'auto_silkscreen_and_3d_audit',
    'set_design_rules',
    'check_courtyards',
    'lint_board',
    'evaluate_stage_gate',
    'auto_repair_board',
    'render_layer_snapshots',
    'export_fastfab_bundle',
    'audit_evidence',
    'inspect_pcb_ast_context',
    'edit_pcb_sexpr',
    'semantic_verify_board',
    'summarize_net_copper',
    'summarize_vias',
    'summarize_board_sections',
    'inspect_spatial_map',
    'shrink_board_outline',
    'run_pcb_script',
    'get_stackup',
    'backannotate_footprints',
    'get_pcb_engines',
    'decompile_pcb_json',
    'sync_pcb_json',
    'lamina_check',
    'lamina_review',
] as const;

export const PCB_STAGE_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_get_summary',
        description: 'Inspect the current PCB footprints (filterable by ref or batched refs[]), net assignments, outline, tracks and vias.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string' },
                pcb_path: { type: 'string' },
                ref: { type: 'string' },
                refs: { type: 'array', items: { type: 'string' }, description: 'BATCH component filter (e.g. ["U1", "J1", "C1"]).' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'] },
            },
        },
        metadata: { category: 'PICO_PCB', mutating: false, parallelSafe: true },
    },
    {
        name: 'ecad_edit_pcb',
        description:
            'Create, sync netlist from schematic, configure outline/layers/rules, place footprints, route tracks, pour zones via pcbnew, OR run ARC native Rust 14-rule AST linting, 5-gate verification, bounded auto-repair, and FastFab bundles. BATCH FIRST: use `action: "batch"` with `steps: [{ action, params }, ...]` (up to 20 steps) to combine setup, multi-move, or plane+via sequences into ONE call.',
        parameters: {
            type: 'object',
            required: ['pcb_path', 'action'],
            properties: {
                pcb_path: { type: 'string', description: 'Path to .kicad_pcb file.' },
                action: {
                    type: 'string',
                    enum: [...PCB_EDIT_ACTIONS],
                    description: 'PCB mutation, ARC verification action, or "batch" for sequential multi-step execution.',
                },
                params: {
                    type: 'object',
                    description:
                        'Action parameters (sch_path, width_mm, height_mm, layers, ref, refs, footprint_id, x_mm, y_mm, dx_mm, dy_mm, d_rotation_deg, mode [horizontal|vertical|distribute_x|distribute_y|stack], target_side, rotation_deg, side_mode [auto|top_only|double_sided], edge_margin_mm, courtyard_gap_mm, constraints [{ref,edge,side,rotation_deg}], title, revision, subtitle, text, layer [F.Cu|B.Cu|F.Mask|B.Mask|F.SilkS|B.SilkS], labels [{text,x_mm,y_mm,layer,height_mm}], op [add_text|edit_text|delete_text|nudge_footprint|rotate_footprint|align_footprints|set_net_class_width|delete_traces|read_summary], miter_mm, net_name, x1_mm, y1_mm, x2_mm, y2_mm, drill_mm, clearance_mm, dfm_profile). autoroute executes embedded in-process Rust FastRoute (multi-start parallel optimizer + diff_pairs + length_groups) + strict 45-deg chamfer_traces before KiCad DRC/parity (multi_start=1..8; apply=false previews; timeout_secs=5..300; max_passes=1..100). Also supports get_pcb_engines, decompile_pcb_json, sync_pcb_json (auto_place, autoroute, run_verify), and lamina_check/lamina_review.',
                },
                steps: {
                    type: 'array',
                    maxItems: 20,
                    description: 'For action="batch": ordered list of [{ action, params }] steps executed atomically with stop_on_error=true by default.',
                    items: {
                        type: 'object',
                        required: ['action'],
                        properties: {
                            action: { type: 'string' },
                            params: { type: 'object' },
                        },
                    },
                },
                stop_on_error: { type: 'boolean', description: 'For action="batch": stop on first failed step (default true).' },
            },
        },
        metadata: { category: 'PICO_PCB', mutating: true, parallelSafe: false },
    },
    {
        name: 'ecad_run_drc',
        description:
            'Execute official kicad-cli pcb drc + schematic-to-board net parity + DFM rules + AST lint in ONE call. Stage 5 gate.',
        parameters: {
            type: 'object',
            required: ['pcb_path'],
            properties: {
                pcb_path: { type: 'string', description: 'Path to .kicad_pcb file.' },
                project_root: { type: 'string', description: 'Optional project root directory.' },
                schematic_parity: { type: 'boolean', description: 'Check schematic-to-PCB parity (default true).' },
                dfm_profile: {
                    type: 'string',
                    enum: ['jlcpcb_2layer', 'jlcpcb_4layer', 'pcbway_standard'],
                    description: 'Target fab DFM rules profile.',
                },
                level: { type: 'string', enum: ['summary', 'standard', 'full'], description: 'Detail level (default standard).' },
            },
        },
        metadata: { category: 'PICO_PCB', mutating: false, parallelSafe: true },
    },
    {
        name: 'ecad_export',
        description:
            'Export PCB/schematic manufacturing deliverables via official kicad-cli (gated on DRC pass). BATCH FIRST: pass `targets: ["gerbers", "drill", "bom_csv", "pos_csv", "step"]` to export ALL requested manufacturing artifacts in ONE call.',
        parameters: {
            type: 'object',
            properties: {
                target: {
                    type: 'string',
                    enum: ['pcb_svg', 'pcb_glb', 'step', 'bom_csv', 'pos_csv', 'gerbers', 'drill', 'netlist', 'sch_svg', 'sch_pdf'],
                    description: 'Single export target (prefer `targets[]` when exporting multiple deliverables).',
                },
                targets: {
                    type: 'array',
                    maxItems: 10,
                    items: { type: 'string', enum: ['pcb_svg', 'pcb_glb', 'step', 'bom_csv', 'pos_csv', 'gerbers', 'drill', 'netlist', 'sch_svg', 'sch_pdf'] },
                    description: 'BATCH export targets (up to 10 deliverables in ONE call).',
                },
                project_root: { type: 'string', description: 'Project root directory.' },
                pcb_path: { type: 'string', description: 'Path to .kicad_pcb file.' },
                sch_path: { type: 'string', description: 'Optional path to .kicad_sch file.' },
                output_dir: { type: 'string', description: 'Output folder for generated deliverables.' },
                layers: { type: 'array', items: { type: 'string' }, description: 'Layer list for Gerber/SVG export.' },
            },
        },
        metadata: { category: 'PICO_PCB', mutating: true, parallelSafe: false },
    },
    {
        name: 'ecad_visualize',
        description: 'Interactive UI camera/layer/spotlight/X-Ray/violation-zoom control for showing parts, nets, or DRC/ERC defects live on screen (use ecad_snip_view for silent batched visual verification captures).',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Path to .kicad_pcb or .glb file.' },
                tab: { type: 'string', enum: ['pcb_2d', 'pcb_3d', 'schematic'], description: 'Target viewer tab.' },
                ref: { type: 'string', description: 'Component ref (e.g. U1, C12) to zoom and highlight.' },
                net: { type: 'string', description: 'Net name to highlight across copper tracks.' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                layers: { type: 'array', items: { type: 'string' } },
                xray: { type: 'boolean' },
                spotlight: { type: 'boolean' },
                preset: { type: 'string', enum: ['iso', 'top', 'bottom', 'front', 'back', 'left', 'right'] },
                focus_violation: { type: 'string', enum: ['drc', 'erc'] },
                violation_index: { type: 'number' },
            },
        },
        metadata: { category: 'PICO_PCB', mutating: false, parallelSafe: true },
    },
];

/** Returns only the Level-3 tools strictly needed for a specific PCB stage. */
export function getPcbToolsForStage(stageId: PcbStageId): ToolDefinition[] {
    const def = getPcbStage(stageId);
    if (!def) return PCB_STAGE_TOOLS;
    const allowed = new Set(def.requiredTools);
    return PCB_STAGE_TOOLS.filter((t) => allowed.has(t.name));
}
