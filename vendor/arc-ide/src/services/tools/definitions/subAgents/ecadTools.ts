import { StoredToolDefinition } from '../../toolDirectoryService';

export const AUTHENTIC_ECAD_TOOLS: StoredToolDefinition[] = [
    {
        name: 'ecad_check_dependencies',
        namespace: 'sub_agent:pico',
        description: 'Verify KiCad CLI, bundled Python pcbnew, libraries, and arc-kicad-mcp readiness.',
        parameters: { type: 'object', properties: {} },
        category: 'PICO'
    },
    {
        name: 'ecad_workspace_state',
        namespace: 'sub_agent:pico',
        description: 'Read live Circuit UI state (opened project, active tab, recent projects, storage folder) or switch active Circuit tab.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['get', 'switch_tab'] },
                tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
                sheet_index: { type: 'number' },
                directory: { type: 'string' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_open_project',
        namespace: 'sub_agent:pico',
        description: 'Open any KiCad project (.kicad_pro/.kicad_sch/.kicad_pcb, folder, or recent project name) directly in the Circuit UI.',
        parameters: {
            type: 'object',
            required: ['path'],
            properties: {
                path: { type: 'string' },
                preferred_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
                sheet_index: { type: 'number' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_search_symbols',
        namespace: 'sub_agent:pico',
        description: 'Search local .kicad_sym libraries by keyword and optional category.',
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
        category: 'PICO'
    },
    {
        name: 'ecad_get_symbol_info',
        namespace: 'sub_agent:pico',
        description: 'Inspect complete pinout and electrical types for a KiCad symbol lib_id.',
        parameters: {
            type: 'object',
            required: ['lib_id'],
            properties: {
                lib_id: { type: 'string' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'] }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_search_footprints',
        namespace: 'sub_agent:pico',
        description: 'Search local .pretty footprint libraries by keyword.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string' },
                max_results: { type: 'number' },
                level: { type: 'string', enum: ['summary', 'full'] }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_get_summary',
        namespace: 'sub_agent:pico',
        description: 'Inspect schematic layout/health/components/nets or PCB board info. Supports leveled detail for token efficiency.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string' },
                pcb_path: { type: 'string' },
                include_nets: { type: 'boolean' },
                level: { type: 'string', enum: ['summary', 'pins', 'full'] },
                ref: { type: 'string' },
                power_envelope: { type: 'object', description: 'Optional 200% load & transient sizing spec { i_rated_a, v_rail_v, load_step_max_a?, load_step_dt_us?, max_droop_pct?, copper_oz? }.' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_run_erc',
        namespace: 'sub_agent:pico',
        description: 'Execute official kicad-cli sch erc + structural health audit and return JSON violations and pass/fail status.',
        parameters: {
            type: 'object',
            properties: {
                sch_path: { type: 'string' },
                file: { type: 'string' },
                project_root: { type: 'string' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'] }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_run_drc',
        namespace: 'sub_agent:pico',
        description: 'Execute official kicad-cli pcb drc (with schematic parity) and return violations.',
        parameters: {
            type: 'object',
            required: ['pcb_path'],
            properties: {
                pcb_path: { type: 'string' },
                project_root: { type: 'string' },
                schematic_parity: { type: 'boolean' },
                dfm_profile: { type: 'string', enum: ['jlcpcb_2layer', 'jlcpcb_4layer', 'pcbway_standard'] },
                level: { type: 'string', enum: ['summary', 'standard', 'full'] }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_create_schematic',
        namespace: 'sub_agent:pico',
        description: 'Create a new KiCad 9.0 project (.kicad_pro + .kicad_sch + kicad.json, optionally .kicad_pcb) and load it in Circuit UI.',
        parameters: {
            type: 'object',
            properties: {
                project_name: { type: 'string' }, directory: { type: 'string' },
                file_path: { type: 'string' }, paper: { type: 'string' }, overwrite: { type: 'boolean' },
                create_project: { type: 'boolean' }, create_pcb: { type: 'boolean' },
                open_in_editor: { type: 'boolean' },
                board_width_mm: { type: 'number' }, board_height_mm: { type: 'number' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_place_component',
        namespace: 'sub_agent:pico',
        description: 'Place a symbol from local .kicad_sym libraries onto a 1.27mm-snapped schematic coordinate.',
        parameters: {
            type: 'object',
            required: ['file', 'lib_id', 'ref', 'value', 'x', 'y'],
            properties: {
                file: { type: 'string' }, lib_id: { type: 'string' }, ref: { type: 'string' },
                value: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
                angle: { type: 'number', enum: [0, 90, 180, 270] }, footprint: { type: 'string' },
                properties: { type: 'object' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_edit_component',
        namespace: 'sub_agent:pico',
        description: 'Update, move/rotate, or delete a placed schematic component.',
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
        category: 'PICO'
    },
    {
        name: 'ecad_connect_wire',
        namespace: 'sub_agent:pico',
        description: 'Route pin-to-pin wires, connect pin to net label, or add no-connect/label/wire/section headings & bounding boxes.',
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
                refs: { type: 'array', items: { type: 'string' }, description: 'Component references for frame_block.' },
                text: { type: 'string' },
                size: { type: 'number' },
                x: { type: 'number' },
                y: { type: 'number' },
                x2: { type: 'number' },
                y2: { type: 'number' },
                angle: { type: 'number', enum: [0, 90, 180, 270] }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_edit_pcb',
        namespace: 'sub_agent:pico',
        description: 'Create, sync netlist from schematic, add copper pours, or edit a .kicad_pcb board via KiCad bundled Python pcbnew.',
        parameters: {
            type: 'object',
            required: ['pcb_path', 'action'],
            properties: {
                pcb_path: { type: 'string' },
                action: { type: 'string', enum: ['batch', 'create_board', 'sync_from_schematic', 'compute_optimal_board_size', 'set_board_size', 'set_copper_layers', 'set_layer_constraints', 'place_footprint', 'move_rotate_footprint', 'nudge_footprint', 'align_footprints', 'flip_footprint', 'auto_place_board', 'apply_placement_plan', 'route_trace', 'route_net', 'route_diff_pair', 'autoroute', 'chamfer_traces', 'gloss_routes', 'add_teardrops', 'add_via', 'add_zone', 'add_keepout_zone', 'fill_zones', 'pour_empty_space_gnd_flood', 'query_traces', 'delete_traces', 'get_ratsnest', 'check_clearance', 'place_silkscreen_refs', 'add_board_silkscreen', 'add_board_text', 'edit_board_text', 'delete_board_text', 'inspect_layer_items', 'auto_silkscreen_and_3d_audit', 'set_design_rules', 'check_courtyards', 'lint_board', 'evaluate_stage_gate', 'auto_repair_board', 'render_layer_snapshots', 'export_fastfab_bundle', 'audit_evidence', 'inspect_pcb_ast_context', 'edit_pcb_sexpr', 'semantic_verify_board', 'summarize_net_copper', 'summarize_vias', 'summarize_board_sections', 'inspect_spatial_map', 'shrink_board_outline', 'run_pcb_script', 'get_stackup', 'backannotate_footprints', 'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json', 'lamina_check', 'lamina_review'] },
                params: { type: 'object' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_export',
        namespace: 'sub_agent:pico',
        description: 'Export schematic/PCB manufacturing artifacts (sch_svg, sch_pdf, netlist, pcb_svg, pcb_glb, step, bom_csv, pos_csv, gerbers, drill) via kicad-cli.',
        parameters: {
            type: 'object',
            required: ['target'],
            properties: {
                target: { type: 'string', enum: ['sch_svg', 'sch_pdf', 'netlist', 'pcb_svg', 'pcb_glb', 'step', 'bom_csv', 'pos_csv', 'gerbers', 'drill'] },
                project_root: { type: 'string' },
                sch_path: { type: 'string' },
                pcb_path: { type: 'string' },
                output_dir: { type: 'string' },
                layers: { type: 'array', items: { type: 'string' } }
            }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_mcp_call',
        namespace: 'sub_agent:pico',
        description: 'Invoke any tool directly on the native kicad MCP server (arc-kicad-mcp).',
        parameters: {
            type: 'object',
            required: ['tool_name'],
            properties: { tool_name: { type: 'string' }, arguments: { type: 'object' } }
        },
        category: 'PICO'
    },
    {
        name: 'ecad_visualize',
        namespace: 'sub_agent:pico',
        description: 'Pico-exclusive 3D/PCB/Schematic visual inspection tool: inspect Top/Bottom parts or categories ("capacitor", "resistor"), toggle 3D Spotlight/Transparent/Show-Parts, isolate ANY 2D KiCad layer or Separate/Shift mode, frame schematic/PCB components with surroundings, and capture single/multi-angle screenshots.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Optional .glb/.gltf, .kicad_pro, .kicad_pcb, or .kicad_sch file path' },
                tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
                ref: { type: 'string' },
                part: { type: 'string' },
                part_number: { type: 'string' },
                net: { type: 'string' },
                from_ref: { type: 'string' },
                to_ref: { type: 'string' },
                sheet_index: { type: 'number' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                transparent: { type: 'boolean' },
                xray: { type: 'boolean' },
                spotlight: { type: 'boolean' },
                dim_others: { type: 'boolean' },
                show_parts: { type: 'boolean' },
                layers: { type: 'array', items: { type: 'string' } },
                layer: { type: 'string' },
                isolate_layer: { type: 'string' },
                layer_mode: { type: 'string', enum: ['all', 'shift', 'separate'] },
                shift_index: { type: 'number' },
                stack_3d: { type: 'boolean' },
                surroundings: { type: 'number' },
                camera: { type: 'object' },
                preset: { type: 'string', enum: ['iso', 'iso_ne', 'iso_nw', 'iso_se', 'iso_sw', 'top', 'bottom', 'bottom_iso', 'front', 'back', 'left', 'right', 'edge_on'] },
                azimuth_deg: { type: 'number' },
                elevation_deg: { type: 'number' },
                delta_azimuth_deg: { type: 'number' },
                delta_elevation_deg: { type: 'number' },
                axis: { description: 'Vector [x,y,z] or "+x"|"-x"|"+y"|"-y"|"+z"|"-z"' },
                camera_position: { type: 'array', items: { type: 'number' } },
                target_position: { type: 'array', items: { type: 'number' } },
                zoom: { type: 'number' },
                distance: { type: 'number' },
                fit: { type: 'boolean' },
                capture: { type: 'boolean' },
                angles: { type: 'array', items: { type: 'object' } },
                max_width: { type: 'integer' },
                focus_violation: { type: 'string', enum: ['erc', 'drc'], description: 'Auto-zoom onto the Nth unresolved ERC or DRC violation.' },
                violation_index: { type: 'integer' },
                focus_coords: { type: 'array', items: { type: 'number' } },
                silent: { type: 'boolean' }
            }
        },
        category: 'PICO'
    },
    {
        name: 'snip_ui',
        namespace: 'sub_agent:pico',
        description: 'Silently capture single or multi-angle images of 3D (.glb/.gltf with spotlight/transparent), PCB 2D (specific KiCad layer(s) or separate mode), Schematic (component + surroundings), split pane, element @ref, CSS selector, quadrant, or pixel rect without showing crop UI.',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'Capture target: "circuit", "active_pane", "command_panel", "workspace", "screen", "modal", or any TileId' },
                pane_id: { type: 'string' },
                ref: { type: 'string' },
                selector: { type: 'string' },
                file: { type: 'string' },
                ecad_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
                part_ref: { type: 'string' },
                part_number: { type: 'string' },
                part: { type: 'string' },
                net: { type: 'string' },
                transparent: { type: 'boolean' },
                xray: { type: 'boolean' },
                spotlight: { type: 'boolean' },
                dim_others: { type: 'boolean' },
                show_parts: { type: 'boolean' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                layers: { type: 'array', items: { type: 'string' } },
                layer: { type: 'string' },
                isolate_layer: { type: 'string' },
                layer_mode: { type: 'string', enum: ['all', 'shift', 'separate'] },
                shift_index: { type: 'number' },
                stack_3d: { type: 'boolean' },
                surroundings: { type: 'number' },
                camera: { type: 'object' },
                angles: { type: 'array', items: { type: 'object' } },
                quadrant: { type: 'string', enum: ['full', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-half', 'bottom-half', 'left-half', 'right-half', 'center'] },
                rect: {
                    type: 'object',
                    properties: {
                        x: { type: 'number' },
                        y: { type: 'number' },
                        width: { type: 'number' },
                        height: { type: 'number' },
                        normalized: { type: 'boolean' }
                    }
                },
                format: { type: 'string', enum: ['jpeg', 'png', 'webp'] },
                max_width: { type: 'integer' },
                include_tree: { type: 'boolean' }
            }
        },
        category: 'PICO'
    }
];

export const AUTHENTIC_CIRCUIT_TOOLS = AUTHENTIC_ECAD_TOOLS;

