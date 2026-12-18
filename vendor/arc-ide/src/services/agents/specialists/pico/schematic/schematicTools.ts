/**
 * schematicTools.ts — Lean 3-Stage Tool Definitions for the Schematic Design System.
 *
 * Active `SCHEMATIC_STAGE_TOOLS` exposes the unified high-automation core (~9 stage tools)
 * covering Stage 1 (Grounding & Sizing), Stage 2 (One-Shot JSON Compile & Surgical Edits),
 * and Stage 3 (Unified Lint/Repair, Official ERC & Visual Snip).
 * Granular/legacy helpers remain in `LEGACY_SCHEMATIC_TOOLS` (discoverable via `tool_search`).
 */

import { ToolDefinition } from '../../../types';
import { ECAD_NETS_TOOL } from '../netTools';
import { LEGACY_SCHEMATIC_PLAN_TOOLS, SCHEMATIC_PLAN_TOOLS } from './schematicPlanTools';
import { getSchematicStage, SchematicStageId } from './schematicStages';

export const SCHEMATIC_STAGE_TOOLS: ToolDefinition[] = [
    ECAD_NETS_TOOL,
    {
        name: 'ecad_lookup_library',
        description:
            'PRIMARY Unified KiCad 9 Library Search, Pin Inspector & Batch BOM Verifier (replaces separate symbol/footprint/info/verify tools). BATCH FIRST: pass `queries[]` to search multiple symbols+footprints in parallel, `lib_ids[]` to inspect full pinouts, and/or `verify[]` (up to 32 parts) to verify exact `lib_id` + `footprint` + pins (with auto-suggestions on miss) in ONE call.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Single keyword search (prefer `queries[]` when looking up >1 part).' },
                lib_id: { type: 'string', description: 'Single exact KiCad Library:Symbol ID to inspect (prefer `lib_ids[]` or `verify[]`).' },
                queries: {
                    type: 'array',
                    maxItems: 16,
                    description: 'BATCH keyword search (up to 16 parts in parallel): string or { query, kind?: "both"|"symbol"|"footprint", category?, max_results?, include_pins? }.',
                    items: { oneOf: [{ type: 'string' }, { type: 'object' }] }
                },
                lib_ids: {
                    type: 'array',
                    maxItems: 24,
                    items: { type: 'string' },
                    description: 'BATCH exact symbol pinout lookup (e.g. ["Device:R", "Regulator_Linear:AMS1117-3.3"]).'
                },
                verify: {
                    type: 'array',
                    maxItems: 32,
                    description: 'BATCH BOM verifier (up to 32 parts in ONE call): verify exact lib_id, footprint, and pin numbers, returning compact pin maps + suggested_symbols/suggested_footprints on miss.',
                    items: {
                        type: 'object',
                        required: ['lib_id'],
                        properties: {
                            lib_id: { type: 'string', description: 'Exact KiCad Library:Symbol ID.' },
                            footprint: { type: 'string', description: 'Exact Library:Footprint ID, or omit to verify/use symbol default.' },
                            pins: { type: 'array', items: { type: 'string' }, description: 'Optional pin numbers to verify.' }
                        }
                    }
                },
                kind: { type: 'string', enum: ['both', 'symbol', 'footprint'], description: 'What libraries to query (default "both").' },
                type: { type: 'string', enum: ['both', 'symbol', 'footprint'], description: 'Alias for kind.' },
                category: { type: 'string', description: 'Optional category hint (mcu, regulator, connector, passive, sensor, diode).' },
                max_results: { type: 'number', description: 'Max matches per query (default 6 in batch, 8 single).' },
                include_pins: { type: 'boolean', description: 'Include pin preview for top symbol match (default true).' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_research_supporting_components',
        description:
            'Stage 1 Supporting Parts & Inline Power Sizing: Resolves required companion passives (0.1uF/10uF decoupling, RC debounce, reset/boot strapping, crystal load caps, I2C pull-ups, USB-C 5.1k CC, flyback diodes) across ALL architectures[] and subsystems[] in ONE call, computes 200% transient power envelope sizing inline when `i_rated_a` & `v_rail_v` are provided, and optionally audits an existing `.kicad_sch` for gaps.',
        parameters: {
            type: 'object',
            properties: {
                architectures: { type: 'array', items: { type: 'string' }, description: 'Target MCU/SoC architectures (e.g. stm32, esp32, rp2040, avr, nrf52).' },
                subsystems: { type: 'array', items: { type: 'string' }, description: 'Supporting subsystems (e.g. decoupling, switch, reset, crystal, i2c, spi, uart, usb_c, can, rs485, led, mosfet, ldo, buck).' },
                interfaces: { type: 'array', items: { type: 'string' }, description: 'Optional alias for interfaces/buses.' },
                requirements: { type: 'string', description: 'Free-form circuit requirements text for automatic subsystem/architecture discovery.' },
                sch_path: { type: 'string', description: 'Optional existing .kicad_sch path to audit for missing/mismatched supporting parts.' },
                vcc_v: { type: 'number', description: 'Nominal logic rail voltage (default 3.3V).' },
                vin_v: { type: 'number', description: 'Input rail voltage (for regulator/voltage derating).' },
                vin_max_v: { type: 'number', description: 'Max input/peer signal voltage (for ADC dividers or 5V->3.3V level shifting).' },
                i2c_speed_khz: { type: 'number', description: 'I2C bus clock in kHz (100, 400, 1000).' },
                bus_capacitance_pf: { type: 'number', description: 'Estimated I2C bus capacitance in pF (default 100pF).' },
                crystal_cl_pf: { type: 'number', description: 'Target crystal datasheet load capacitance CL in pF (default 18pF).' },
                debounce_ms: { type: 'number', description: 'Required hardware switch debounce time constant in ms (default 5ms).' },
                led_vf_v: { type: 'number', description: 'LED forward voltage in V (default 2.0V).' },
                led_if_ma: { type: 'number', description: 'Desired LED drive current in mA (default 5mA).' },
                i_rated_a: { type: 'number', description: 'Optional continuous rated load current (A) to compute inline 200% transient power sizing.' },
                v_rail_v: { type: 'number', description: 'Optional target rail voltage (V) for inline 200% transient power sizing.' },
                load_step_max_a: { type: 'number', description: 'Optional peak transient load step in Amperes.' },
                load_step_dt_us: { type: 'number', description: 'Optional transient rise time in microseconds.' },
                max_droop_pct: { type: 'number', description: 'Optional allowable rail droop % (default 3%).' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_manage_component',
        description:
            'PRIMARY Low-Level Component Properties & Spatial Tool (KiCad right-click Properties): Inspect (returns at_mm, grid_50mil, grid_100mil, and pin coords), edit (value, footprint, datasheet, at_mm, dx_grid, dy_grid, dx_mm, dy_mm, angle, rotate_deg, mirror, unit, in_bom, on_board, dnp, move_wires, custom fields), or delete by ref or UUID, auto-syncing kicad.json. BATCH FIRST: use `batch_fetch`/`targets[]`, `batch_write`/`updates[]`, or `batch_delete`/`targets[]`.',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                file: { type: 'string', description: 'Path to kicad.json or .kicad_sch (defaults to active project).' },
                action: { type: 'string', enum: ['fetch', 'batch_fetch', 'write', 'batch_write', 'delete', 'batch_delete'], description: 'Operation to perform.' },
                target: { type: 'string', description: 'Single component designator (e.g. U1) or KiCad UUID.' },
                targets: { type: 'array', items: { type: 'string' }, description: 'BATCH targets (up to 32 refs or UUIDs) for fetch/batch_fetch or delete/batch_delete.' },
                dx_grid: { type: 'number', description: 'Relative horizontal shift in 50-mil grid steps (1 grid = 1.27 mm).' },
                dy_grid: { type: 'number', description: 'Relative vertical shift in 50-mil grid steps (1 grid = 1.27 mm).' },
                dx_mm: { type: 'number', description: 'Relative horizontal shift in mm.' },
                dy_mm: { type: 'number', description: 'Relative vertical shift in mm.' },
                angle: { type: 'number', description: 'Absolute symbol rotation (0, 90, 180, 270).' },
                rotate_deg: { type: 'number', description: 'Relative rotation delta in degrees (e.g. +90, +180, -90).' },
                patch: {
                    type: 'object',
                    description: 'For write: { reference?, value?, footprint?, datasheet?, description?, at_mm?: [x,y], dx_grid?, dy_grid?, dx_mm?, dy_mm?, angle?, rotate_deg?, mirror?: "x"|"y"|"none", unit?, in_bom?, on_board?, dnp?, exclude_from_sim?, fields_autoplaced?, move_wires?, properties?: { Key: { value?, at_mm?, angle?, hidden?, font_size_mm? } }, remove_properties?: string[] }.'
                },
                updates: {
                    type: 'array',
                    items: { type: 'object' },
                    description: 'For batch_write: array of { target, ...patchFields } items.'
                }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_manage_layout',
        description:
            'PRIMARY Spatial Layout, Multi-Sheet & Block Manager: inspect_layout, list_structure, move_group, move_label, move_wire, tidy_labels, full internal sheet CRUD (add_sheet, edit_sheet, rename_sheet, delete_sheet), full block CRUD (add_block, edit_block, rename_block, delete_block, move_block), OR `action: "batch"` with `operations[]` (1..24 ops in ONE call).',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                file: { type: 'string', description: 'Path to kicad.json or .kicad_sch (defaults to active project).' },
                action: {
                    type: 'string',
                    enum: [
                        'inspect_layout', 'list_structure', 'move_group', 'move_label', 'move_wire',
                        'add_sheet', 'edit_sheet', 'rename_sheet', 'delete_sheet',
                        'add_block', 'edit_block', 'rename_block', 'delete_block', 'move_block',
                        'tidy_labels', 'batch'
                    ]
                },
                refs: { type: 'array', items: { type: 'string' }, description: 'For move_group: component refs or UUIDs.' },
                block_id: { type: 'string', description: 'Target block ID (add_block/edit_block/rename_block/delete_block/move_block/move_group).' },
                new_block_id: { type: 'string', description: 'For rename_block: new unique block ID.' },
                dx_grid: { type: 'number', description: 'Horizontal shift in 50-mil grid increments (1 grid = 1.27 mm).' },
                dy_grid: { type: 'number', description: 'Vertical shift in 50-mil grid increments (1 grid = 1.27 mm).' },
                dx_mm: { type: 'number', description: 'Horizontal shift in mm (snapped to 1.27mm grid).' },
                dy_mm: { type: 'number', description: 'Vertical shift in mm (snapped to 1.27mm grid).' },
                net_name: { type: 'string', description: 'Target net name for move_label or move_wire.' },
                label_text: { type: 'string', description: 'Label text to reposition with move_label.' },
                at_mm: { type: 'array', items: { type: 'number' }, description: 'Explicit [x, y] mm destination or target coordinate.' },
                angle: { type: 'number', description: 'New angle (0, 90, 180, 270) for move_label.' },
                sheet_id: { type: 'string', description: 'Target internal sheet ID (add_sheet/edit_sheet/rename_sheet/delete_sheet/add_block).' },
                new_sheet_id: { type: 'string', description: 'For rename_sheet: new unique internal sheet ID (auto-updates inter_sheet_connections & filename).' },
                target_sheet_id: { type: 'string', description: 'Destination sheet ID or "root" (move_block/add_block).' },
                move_blocks_to: { type: 'string', description: 'For delete_sheet: optional destination sheet ID or "root" to preserve blocks before deleting sheet.' },
                title: { type: 'string', description: 'Human-readable sheet or block title.' },
                filename: { type: 'string', description: 'Internal sheet .kicad_sch filename (add_sheet/edit_sheet/rename_sheet).' },
                paper: { type: 'string', description: 'Sheet paper size (e.g. A4, A3, A2) for add_sheet/edit_sheet.' },
                row: { type: 'number', description: 'Layout row hint for sheet or block.' },
                ports: { type: 'array', items: { type: 'object' }, description: 'Full hierarchical ports list [{ name, type/direction, side? }] for add_sheet/edit_sheet.' },
                add_ports: { type: 'array', items: { type: 'object' }, description: 'For edit_sheet/add_sheet: append or update hierarchical ports [{ name, type }].' },
                remove_ports: { type: 'array', items: { type: 'string' }, description: 'For edit_sheet: remove hierarchical ports by name (cleans inter_sheet_connections).' },
                bounds: { type: 'array', items: { type: 'number' }, description: 'For add_block/edit_block: optional [x1, y1, x2, y2] mm bounds.' },
                power_flags: { type: 'array', items: { type: 'string' }, description: 'For add_block/edit_block: power flag nets (e.g. ["+3V3", "GND"]).' },
                notes: { type: 'array', items: { type: 'string' }, description: 'For add_block/edit_block: annotation notes.' },
                operations: { type: 'array', items: { type: 'object' }, description: 'For batch (1..24): array of layout/sheet/block operations [{ action, ... }].' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_lint_and_repair_schematic',
        description:
            'Standalone S-Expression Linter & Auto-Repair (SCH_LINT_001..014, subcircuit vectors, hierarchy parity, label polish, no_connect termination). Tip: you can also run this + official KiCad ERC in ONE call via `ecad_run_erc({ sch_path, auto_repair: true })`.',
        parameters: {
            type: 'object',
            required: ['sch_path'],
            properties: {
                sch_path: { type: 'string', description: 'Path to .kicad_sch file.' },
                auto_repair: { type: 'boolean', description: 'Set true to run candidate-verified auto-repair and smart label polish.' },
                unconnected_policy: {
                    type: 'string',
                    enum: ['no_connect', 'gpio_uart_tp', 'test_point'],
                    description: 'Policy used when auto-terminating floating IC pins (default no_connect).'
                }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_run_erc',
        description:
            'PRIMARY Stage 3 Verification Gate: Execute official kicad-cli sch erc + structural health audit. Set `auto_repair: true` to run S-expr lint, hierarchy parity, label polish, candidate auto-repair AND official KiCad CLI ERC all in ONE call!',
        parameters: {
            type: 'object',
            properties: {
                sch_path: { type: 'string', description: 'Path to root .kicad_sch file.' },
                file: { type: 'string', description: 'Alias for sch_path.' },
                project_root: { type: 'string', description: 'Optional project root directory.' },
                auto_repair: { type: 'boolean', description: 'Run unified lint + auto-repair + label polish BEFORE running official kicad-cli ERC (one-shot verification).' },
                unconnected_policy: { type: 'string', enum: ['no_connect', 'gpio_uart_tp', 'test_point'] },
                level: { type: 'string', enum: ['summary', 'standard', 'full'], description: 'Detail level (default standard).' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_snip_view',
        description:
            'Unified Visual Inspection, Compare & Camera Tool (Schematic, PCB 2D, 3D). Supports side-by-side Compare (`compare: "3d_pcb"` for 3D Top View + selectable PCB `right_layer`, or `"pcb_layers"` for `left_layer` vs `right_layer`), auto-offset zoom onto any `ref` or `position_mm: [x,y]`, full 3D/2D rotation/pan/zoom/X-Ray/spotlight/layer isolation, live camera-only moves (`capture: false`), and `views[]` batching (up to 6).',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Optional .kicad_sch/.kicad_pcb path.' },
                view: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Target canvas (auto-inferred from compare/preset/layers).' },
                compare: { type: 'string', enum: ['3d_pcb', 'pcb_layers', 'off'], description: 'Side-by-side synchronized compare: "3d_pcb" (3D Top + right_layer) or "pcb_layers" (left_layer vs right_layer).' },
                left_layer: { type: 'string', description: 'Left layer for pcb_layers compare (default F.Cu).' },
                right_layer: { type: 'string', description: 'Right PCB layer for 3d_pcb (default F.Cu) or pcb_layers (default B.Cu).' },
                ref: { type: 'string', description: 'Component ref (e.g. "U2") to frame with auto-offset padding.' },
                position_mm: { type: 'array', items: { type: 'number' }, description: 'Board [x_mm, y_mm] target to zoom onto with offset_mm.' },
                offset_mm: { type: 'number', description: 'Padding/radius around ref or position_mm in mm (auto-sized if omitted).' },
                net: { type: 'string', description: 'Highlight net across 2D/3D copper.' },
                block: { type: 'string', description: 'Schematic block name/ID.' },
                layers: { type: 'array', items: { type: 'string' }, description: '2D layers to isolate (e.g. ["F.CrtYd","Edge.Cuts"]).' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                preset: { type: 'string', enum: ['iso', 'top', 'bottom', 'front', 'back', 'left', 'right', 'edge_on'] },
                azimuth_deg: { type: 'number', description: '3D orbit azimuth deg.' },
                elevation_deg: { type: 'number', description: '3D orbit elevation deg.' },
                delta_azimuth_deg: { type: 'number', description: 'Relative 3D horizontal rotation deg.' },
                delta_elevation_deg: { type: 'number', description: 'Relative 3D tilt deg.' },
                pan_mm: { type: 'array', items: { type: 'number' }, description: 'Relative pan [dx_mm, dy_mm].' },
                zoom: { type: 'number', description: 'Zoom multiplier (>1 closer, <1 wider).' },
                rotate_deg: { type: 'number', description: '2D view rotation (0/90/180/270).' },
                flip: { type: 'boolean', description: 'Flip 2D view.' },
                fit: { type: 'boolean', description: 'Fit full board/sheet.' },
                xray: { type: 'boolean' },
                spotlight: { type: 'boolean' },
                show_parts: { type: 'boolean' },
                focus_violation: { type: 'string', enum: ['drc', 'erc'] },
                violation_index: { type: 'number' },
                capture: { type: 'boolean', description: 'Return screenshot (default true; false for live camera move only).' },
                mode: { type: 'string', enum: ['sheet', 'block', 'component', 'board'] },
                sheet_name: { type: 'string' },
                sheet_index: { type: 'number' },
                max_width: { type: 'number' },
                views: { type: 'array', maxItems: 6, description: 'Batch up to 6 views/compares/angles in one call.', items: { type: 'object' } }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    }
];

export const LEGACY_SCHEMATIC_TOOLS: ToolDefinition[] = [
    ...SCHEMATIC_PLAN_TOOLS,
    ...LEGACY_SCHEMATIC_PLAN_TOOLS,
    {
        name: 'ecad_verify_schematic_parts',
        description: 'Legacy alias (unified inside ecad_lookup_library({ verify: [...] })). Verifies up to 32 KiCad lib_ids, footprints, and pins in one batch.',
        parameters: {
            type: 'object',
            required: ['parts'],
            properties: {
                parts: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 32,
                    items: {
                        type: 'object',
                        required: ['lib_id'],
                        properties: {
                            lib_id: { type: 'string' },
                            footprint: { type: 'string' },
                            pins: { type: 'array', items: { type: 'string' } }
                        }
                    }
                }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_edit_component',
        description: 'Legacy surgical component editor (superseded by ecad_manage_component which exposes all KiCad right-click properties and UUIDs).',
        parameters: {
            type: 'object',
            required: ['file', 'ref', 'action'],
            properties: {
                file: { type: 'string' },
                ref: { type: 'string' },
                action: { type: 'string', enum: ['update', 'move_rotate', 'delete'] },
                x: { type: 'number' },
                y: { type: 'number' },
                angle: { type: 'number', enum: [0, 90, 180, 270] },
                value: { type: 'string' },
                footprint: { type: 'string' },
                new_ref: { type: 'string' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_list_schematic_blocks',
        description: 'Read the saved schematic sheet frames and [left, top, right, bottom] bounds in mm.',
        parameters: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string', description: 'Target .kicad_sch path.' } }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_create_schematic',
        description: 'Legacy explicit initializer: Create an empty .kicad_pro + .kicad_sch. Note ecad_apply_schematic_plan creates missing files automatically.',
        parameters: {
            type: 'object',
            required: ['file_path'],
            properties: {
                file_path: { type: 'string', description: 'Target .kicad_sch file path.' },
                paper: { type: 'string', enum: ['A4', 'A3'], description: 'Paper size (default A3).' },
                overwrite: { type: 'boolean', description: 'Set true to overwrite if file already exists.' },
                create_project: { type: 'boolean', description: 'Create sibling .kicad_pro project file (default true).' },
                open_in_editor: { type: 'boolean', description: 'Open the created project in Circuit (default true).' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_calculate_power_envelope',
        description: 'Standalone 200% transient power envelope calculator (also inline inside ecad_research_supporting_components).',
        parameters: {
            type: 'object',
            required: ['i_rated_a', 'v_rail_v'],
            properties: {
                i_rated_a: { type: 'number', description: 'Continuous rated current in Amperes.' },
                v_rail_v: { type: 'number', description: 'Nominal rail voltage in Volts.' },
                load_step_max_a: { type: 'number', description: 'Peak transient load step (default 2 * i_rated_a).' },
                load_step_dt_us: { type: 'number', description: 'Transient rise time in microseconds.' },
                max_droop_pct: { type: 'number', description: 'Maximum allowable rail droop % (default 3%).' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_size_schematic_blocks',
        description: 'Manual block sizing helper (handled automatically inside ecad_apply_schematic_plan).',
        parameters: {
            type: 'object',
            required: ['blocks'],
            properties: {
                persona: { type: 'string', enum: ['production_engineer', 'prototyping_engineer', 'hobbyist_student'] },
                lifecycle: { type: 'string', enum: ['final_mass_production', 'first_prototype_evt', 'verification_dvt'] },
                unconnected_policy: { type: 'string', enum: ['no_connect', 'gpio_uart_tp', 'test_point'] },
                power_source_entry: { type: 'string', enum: ['internal_battery', 'external_barrel_jack', 'screw_terminal', 'pin_header', 'usb_c_pd'] },
                blocks: { type: 'array', items: { type: 'object' } }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_search_symbols',
        description: 'Symbol-only KiCad library search (unified in ecad_lookup_library).',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string' },
                category: { type: 'string' },
                max_results: { type: 'number' },
                level: { type: 'string', enum: ['summary', 'full'] }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_get_symbol_info',
        description: 'Single-symbol pin inspector (batched in ecad_verify_schematic_parts / ecad_lookup_library).',
        parameters: {
            type: 'object',
            required: ['lib_id'],
            properties: {
                lib_id: { type: 'string' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'] }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_edit_schematic_sexpr',
        description: 'Low-level fallback for raw S-expression edits by UUID when semantic tools cannot express an edit.',
        parameters: {
            type: 'object',
            required: ['file'],
            properties: {
                file: { type: 'string' },
                mode: { type: 'string', enum: ['inspect', 'preview', 'apply', 'revert'] },
                ref: { type: 'string' },
                edits: { type: 'array', items: { type: 'object' } },
                expected_revision: { type: 'string' },
                proposed_revision: { type: 'string' },
                allow_net_changes: { type: 'boolean' },
                undo_token: { type: 'string' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_optimize_schematic_labels',
        description: 'Standalone label collision pass (automatically invoked by ecad_apply_schematic_plan & ecad_lint_and_repair_schematic).',
        parameters: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string' } }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_audit_hierarchical_sheets',
        description: 'Standalone hierarchical parity checker (automatically invoked by ecad_lint_and_repair_schematic).',
        parameters: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string' } }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_place_component',
        description: 'Low-level single-symbol manual placement (prefer ecad_apply_schematic_plan).',
        parameters: {
            type: 'object',
            required: ['file', 'lib_id', 'ref', 'value', 'x', 'y'],
            properties: {
                file: { type: 'string' },
                lib_id: { type: 'string' },
                ref: { type: 'string' },
                value: { type: 'string' },
                x: { type: 'number' },
                y: { type: 'number' },
                angle: { type: 'number', enum: [0, 90, 180, 270] },
                footprint: { type: 'string' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_connect_wire',
        description: 'Low-level single-wire/label/box helper (prefer ecad_apply_schematic_plan or ecad_nets).',
        parameters: {
            type: 'object',
            required: ['file', 'mode'],
            properties: {
                file: { type: 'string' },
                mode: {
                    type: 'string',
                    enum: ['pin_to_pin', 'pin_to_net', 'add_no_connect', 'add_label', 'add_wire', 'add_text', 'add_box', 'frame_block']
                },
                from_ref: { type: 'string' },
                from_pin: { type: 'string' },
                to_ref: { type: 'string' },
                to_pin: { type: 'string' },
                ref: { type: 'string' },
                pin: { type: 'string' },
                net_name: { type: 'string' },
                label_type: { type: 'string', enum: ['local', 'global', 'hierarchical'] },
                text: { type: 'string' },
                refs: { type: 'array', items: { type: 'string' } },
                size: { type: 'number' },
                x: { type: 'number' },
                y: { type: 'number' },
                x2: { type: 'number' },
                y2: { type: 'number' }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_verify_subcircuit_vectors',
        description: 'Standalone subcircuit completeness check (automatically invoked inside ecad_lint_and_repair_schematic).',
        parameters: {
            type: 'object',
            required: ['sch_path'],
            properties: { sch_path: { type: 'string' } }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_get_schematic_ast',
        description: 'Inspect native Rust parsed .kicad_sch S-expression AST items (wires, labels, junctions, components).',
        parameters: {
            type: 'object',
            required: ['sch_path'],
            properties: { sch_path: { type: 'string' } }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: false, parallelSafe: true }
    }
];

export const ALL_SCHEMATIC_TOOLS: ToolDefinition[] = [
    ...SCHEMATIC_STAGE_TOOLS,
    ...LEGACY_SCHEMATIC_TOOLS,
];

/** Returns only the Level-3 tools strictly needed for a specific Schematic stage. */
export function getSchematicToolsForStage(stageId: SchematicStageId | number | string): ToolDefinition[] {
    const def = getSchematicStage(stageId);
    if (!def) return SCHEMATIC_STAGE_TOOLS;
    const allowed = new Set(def.requiredTools);
    return ALL_SCHEMATIC_TOOLS.filter((t) => allowed.has(t.name));
}

export * from './harness';
