/**
 * schematicStages.ts — Formal 3-Stage Schematic Definitions & Native Rust/AST Gates
 * Aligned with the ARC One-Shot Declarative Schematic JSON Compiler & KiCad 9 ERC Harness.
 */

export type SchematicStageId =
    | 'stage_1_ground_parts'
    | 'stage_2_compile_schematic'
    | 'stage_3_verify_erc';

export interface SchematicStageDefinition {
    id: SchematicStageId;
    order: 1 | 2 | 3;
    name: string;
    description: string;
    docPath?: string;
    requiredTools: string[];
    allowedActions?: string[];
    lintRules?: string[];
    linters: string[];
    verificationGates: string[];
    exitGate?: string;
    nextStage?: SchematicStageId | 'pcb_stage_1';
    corpusPriors?: string[];
}

export const SCHEMATIC_STAGES: Record<SchematicStageId, SchematicStageDefinition> = {
    stage_1_ground_parts: {
        id: 'stage_1_ground_parts',
        order: 1,
        name: 'Stage 1: Deep Circuit Research (mode="circuit_design")',
        description:
            'Call deep_web_search({ mode: "circuit_design", query: "<natural-language circuit & connections>" }) ONCE to gather KiCad 9 symbol IDs, footprints, pin-to-net wiring, and production supporting passives, then proceed directly to writing others/circuit/kicad.json (which auto-validates all symbols, pins & footprints in parallel).',
        docPath: 'docs/pico_schematic/STAGE_1_SPECS_ARCHITECTURE.md',
        requiredTools: [
            'deep_web_search',
            'ecad_lookup_library',
            'ecad_research_supporting_components',
            'ecad_verify_schematic_parts',
        ],
        allowedActions: [
            'deep_web_search',
            'read_file',
            'lookup_library',
            'research_supporting_components',
            'verify_schematic_parts',
            'write_file',
            'edit_file',
        ],
        lintRules: ['SCH_LINT_001', 'SCH_LINT_002', 'SCH_LINT_010'],
        linters: [
            'deep_web_search(mode="circuit_design") returns grounded topology, supporting passives, symbol IDs, footprints, and arc-kicad-v2 contract',
            'Writing kicad.json triggers instant super-parallel Rust validation across all symbols, pins, and footprints',
        ],
        verificationGates: [
            'Circuit architecture, supporting passives, and pin-to-net connections researched via deep_web_search({ mode: "circuit_design" })',
        ],
        exitGate:
            'Circuit research complete via deep_web_search({ mode: "circuit_design" }); write others/circuit/kicad.json directly to trigger parallel symbol/pin/footprint verification.',
        nextStage: 'stage_2_compile_schematic',
        corpusPriors: [
            'Call deep_web_search({ mode: "circuit_design", query: "..." }) ONCE instead of per-part ecad_lookup_library or shell footprint searches',
            'Write others/circuit/kicad.json directly — the Rust post-write hook verifies every symbol lib, pin, and footprint in parallel and returns exact suggestions on any miss',
            'On existing projects, read others/circuit/kicad.json or run ecad_manage_layout({ action: "list_structure" }) first',
        ],
    },
    stage_2_compile_schematic: {
        id: 'stage_2_compile_schematic',
        order: 2,
        name: 'Stage 2: kicad.json Synthesis, Component Properties & Multi-Sheet Layout',
        description:
            'Author or iteratively edit others/circuit/kicad.json (arc-kicad-v2) via write_file / edit_file. The native Rust linter hook automatically validates symbols/pins/footprints/ports and compiles single-sheet or multi-sheet .kicad_sch files atomically, backfilling KiCad UUIDs and default footprints. Use batched ecad_manage_component, ecad_manage_layout, and ecad_nets for surgical edits.',
        docPath: 'docs/pico_schematic/STAGE_3_PLACEMENT_LAYOUT.md',
        requiredTools: [
            'ecad_manage_component',
            'ecad_manage_layout',
            'ecad_nets',
            'ecad_get_summary',
        ],
        allowedActions: [
            'write_file',
            'edit_file',
            'read_file',
            'manage_component',
            'manage_layout',
            'nets',
            'get_summary',
        ],
        lintRules: ['LINT_KJ_001', 'LINT_KJ_002', 'LINT_KJ_003', 'LINT_KJ_004', 'LINT_KJ_005', 'LINT_KJ_006', 'LINT_KJ_007', 'LINT_KJ_008'],
        linters: [
            'Instant Rust kicad.json pre-compile linter on write_file/edit_file (syntax, schema, disk .kicad_sym, pin bounds, unique ref/uuid, port parity, power_flags, .pretty footprints)',
            '2.54mm schematic grid snap, orthogonal Manhattan A* routing & automatic rail bus merging',
            'Automatic PWR_FLAG termination for externally driven power_in rails and default footprint auto-resolution',
        ],
        verificationGates: [
            'others/circuit/kicad.json passes Rust pre-compile linter with 0 errors and compiles cleanly to .kicad_sch',
            'All component UUIDs, footprints, and multi-sheet hierarchical ports synchronized cleanly',
        ],
        exitGate:
            'kicad.json linted and compiled cleanly to .kicad_sch (with batched ecad_manage_component / ecad_manage_layout / ecad_nets refinements as needed).',
        nextStage: 'stage_3_verify_erc',
        corpusPriors: [
            'Edit others/circuit/kicad.json with write_file/edit_file — the Rust linter hook immediately reports any invalid lib, pin, footprint, or port and auto-compiles when valid',
            'BATCH FIRST: use ecad_manage_component({ action: "batch_fetch"|"batch_write"|"batch_delete" }), ecad_manage_layout({ action: "batch", operations: [...] }), and ecad_nets({ action: "batch", operations: [...] }) for multi-part edits in ONE call',
        ],
    },
    stage_3_verify_erc: {
        id: 'stage_3_verify_erc',
        order: 3,
        name: 'Stage 3: One-Shot Lint/Repair + Official ERC & Batched Visual Sign-Off',
        description:
            'Run one-shot lint/repair + hierarchy parity + label polish + official KiCad 9 ERC via ecad_run_erc({ sch_path, auto_repair: true }), and visually inspect sheet + zoomed blocks in ONE batched ecad_snip_view({ views: [...] }) call.',
        docPath: 'docs/pico_schematic/STAGE_5_VERIFICATION_ERC_GATE.md',
        requiredTools: [
            'ecad_run_erc',
            'ecad_snip_view',
            'ecad_manage_component',
            'ecad_manage_layout',
            'ecad_nets',
            'ecad_get_summary',
            'ecad_lint_and_repair_schematic',
        ],
        allowedActions: [
            'run_erc',
            'snip_view',
            'lint_and_repair_schematic',
            'manage_component',
            'manage_layout',
            'nets',
        ],
        lintRules: [
            'SCH_LINT_001',
            'SCH_LINT_002',
            'SCH_LINT_003',
            'SCH_LINT_004',
            'SCH_LINT_005',
            'SCH_LINT_006',
            'SCH_LINT_007',
            'SCH_LINT_008',
            'SCH_LINT_009',
            'SCH_LINT_010',
            'SCH_LINT_011',
            'SCH_LINT_012',
            'SCH_LINT_013',
            'SCH_LINT_014',
            'ERC-PIN-CONTENTION',
            'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE',
        ],
        linters: [
            'One-shot ecad_run_erc({ sch_path, auto_repair: true }): S-expr lint + subcircuit vectors + hierarchy parity + label collision polish + official kicad-cli sch erc (0 errors)',
            'Batched visual inspection via ecad_snip_view({ views: [{ mode: "sheet" }, { mode: "block", block: "..." }] }) confirms readable labels, clean corridors, and crisp wiring',
        ],
        verificationGates: [
            'ecad_run_erc({ auto_repair: true }) PASS with 0 errors',
            'Visual check via ecad_snip_view confirmed',
        ],
        exitGate:
            'ecad_run_erc({ auto_repair: true }) PASS with 0 errors and visual check via ecad_snip_view confirmed.',
        nextStage: 'pcb_stage_1',
        corpusPriors: [
            'Prefer ONE call `ecad_run_erc({ sch_path, auto_repair: true })` instead of separate lint + ERC calls',
            'Capture sheet + key blocks in ONE call via `ecad_snip_view({ views: [{ mode: "sheet" }, { mode: "block", block: "power" }] })`',
            'Fix any ERC or layout issue via edit_file on kicad.json or batched ecad_manage_component / ecad_manage_layout / ecad_nets, then re-verify with ecad_run_erc',
        ],
    },
};

const SCHEMATIC_LEGACY_ALIAS_MAP: Record<string, SchematicStageId> = {
    '1': 'stage_1_ground_parts',
    stage_1: 'stage_1_ground_parts',
    stage_1_ground_parts: 'stage_1_ground_parts',
    stage_1_specs_architecture: 'stage_1_ground_parts',
    stage_2_symbol_part_selection: 'stage_1_ground_parts',

    '2': 'stage_2_compile_schematic',
    stage_2: 'stage_2_compile_schematic',
    stage_2_compile_schematic: 'stage_2_compile_schematic',
    stage_3_placement_layout: 'stage_2_compile_schematic',
    stage_3_placement_grid_discipline: 'stage_2_compile_schematic',
    stage_4_wiring_connectivity: 'stage_2_compile_schematic',
    stage_4_wiring_net_topology: 'stage_2_compile_schematic',

    '3': 'stage_3_verify_erc',
    stage_3: 'stage_3_verify_erc',
    stage_3_verify_erc: 'stage_3_verify_erc',
    stage_5_verification_erc_gate: 'stage_3_verify_erc',
};

export function resolveSchematicStageAlias(stageId: SchematicStageId | number | string): SchematicStageId | undefined {
    const clean = String(stageId ?? '').trim().toLowerCase();
    if (!clean) return undefined;
    return SCHEMATIC_LEGACY_ALIAS_MAP[clean];
}

// Support numeric (1..3) and legacy string indexing on SCHEMATIC_STAGES
(SCHEMATIC_STAGES as any)[1] = SCHEMATIC_STAGES.stage_1_ground_parts;
(SCHEMATIC_STAGES as any)[2] = SCHEMATIC_STAGES.stage_2_compile_schematic;
(SCHEMATIC_STAGES as any)[3] = SCHEMATIC_STAGES.stage_3_verify_erc;
(SCHEMATIC_STAGES as any).stage_1_specs_architecture = SCHEMATIC_STAGES.stage_1_ground_parts;
(SCHEMATIC_STAGES as any).stage_2_symbol_part_selection = SCHEMATIC_STAGES.stage_1_ground_parts;
(SCHEMATIC_STAGES as any).stage_3_placement_layout = SCHEMATIC_STAGES.stage_2_compile_schematic;
(SCHEMATIC_STAGES as any).stage_4_wiring_connectivity = SCHEMATIC_STAGES.stage_2_compile_schematic;
(SCHEMATIC_STAGES as any).stage_5_verification_erc_gate = SCHEMATIC_STAGES.stage_3_verify_erc;

export function listSchematicStages(): SchematicStageDefinition[] {
    return [
        SCHEMATIC_STAGES.stage_1_ground_parts,
        SCHEMATIC_STAGES.stage_2_compile_schematic,
        SCHEMATIC_STAGES.stage_3_verify_erc,
    ];
}

export function getSchematicStage(stageId: SchematicStageId | number | string): SchematicStageDefinition | undefined {
    const resolved = resolveSchematicStageAlias(stageId);
    if (resolved) return SCHEMATIC_STAGES[resolved];
    return (SCHEMATIC_STAGES as any)[stageId];
}

export function getSchematicToolsForStage(stageId: SchematicStageId | number | string): Array<{ name: string; description?: string }> {
    const def = getSchematicStage(stageId);
    if (!def) return [];
    return def.requiredTools.map((name) => ({ name, description: name }));
}

export function getNextSchematicStage(stageId: SchematicStageId): SchematicStageId | 'pcb_stage_1' | undefined {
    const def = getSchematicStage(stageId);
    return def?.nextStage;
}
