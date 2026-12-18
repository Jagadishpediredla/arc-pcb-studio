/**
 * picoTools.ts — Pico ECAD Tool Definitions & On-Demand MCP Partitioning
 *
 * Partitions Pico tools into:
 * 1. Default Schematic Tools (static baseline for 100% KV cache hit rate & 0ms latency)
 * 2. On-Demand `arc-pcb` MCP Server (Footprint discovery, PCB layout/routing, DRC, and fabrication export)
 * 3. On-Demand `arc-3d` MCP Server (3D camera inspection, UI snipping, and native kicad MCP calls)
 *
 * Keeps all 17 authentic tools exported in `PICO_TOOLS` for backward compatibility.
 */

import { ToolDefinition } from '../types';

export const PICO_SCHEMATIC_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_check_dependencies',
        description: 'Verify KiCad CLI, bundled Python pcbnew, official libraries, and arc-kicad-mcp readiness.',
        parameters: { type: 'object', properties: {} },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_workspace_state',
        description: 'Read live Circuit UI state (opened project, active tab schematic/pcb_2d/pcb_3d, selection, recent projects, storage folder) or switch active Circuit tab.',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['get', 'switch_tab'], description: 'get (default) or switch_tab.' },
                tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Target Circuit tab when action=switch_tab.' },
                sheet_index: { type: 'number', description: 'Optional zero-based schematic sheet index.' },
                directory: { type: 'string', description: 'Optional directory path to list KiCad projects inside.' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_open_project',
        description: 'Open any KiCad project (.kicad_pro, .kicad_sch, .kicad_pcb, .glb, folder, or recent project name) directly in the Circuit UI.',
        parameters: {
            type: 'object',
            required: ['path'],
            properties: {
                path: { type: 'string', description: 'Path to KiCad project folder or file anywhere on disk, or recent project name.' },
                preferred_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Optional tab to focus after opening.' },
                sheet_index: { type: 'number', description: 'Optional schematic sheet index.' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: false }
    },
    {
        name: 'ecad_get_summary',
        description: 'Inspect schematic layout/health/components/nets or PCB board info. Supports leveled detail for token efficiency.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                pcb_path: { type: 'string', description: 'Optional path to .kicad_pcb file.' },
                include_nets: { type: 'boolean', description: 'If true, exports and includes compact netlist connectivity.' },
                level: { type: 'string', enum: ['summary', 'pins', 'full'], description: 'summary (default for >12 parts), pins (resolved pin coords), full (all props + pins).' },
                ref: { type: 'string', description: 'Optional reference designator filter (e.g. U1) to inspect a single component pins cleanly.' },
                power_envelope: { type: 'object', description: 'Optional 200% load & transient sizing spec { i_rated_a, v_rail_v, load_step_max_a?, load_step_dt_us?, max_droop_pct?, copper_oz? }.' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_search_symbols',
        description: 'Search local KiCad .kicad_sym libraries by keyword and optional category.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Symbol keyword (e.g. R, C, ESP32-S3, LM1117).' },
                category: { type: 'string', description: 'Optional category hint (resistor, capacitor, mcu, ic, connector, sensor, power).' },
                max_results: { type: 'number', description: 'Max results (default 15).' },
                level: { type: 'string', enum: ['summary', 'full'], description: 'summary omits extra metadata (default).' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_get_symbol_info',
        description: 'Inspect pins, pin numbers, coordinates, electrical types, and properties for a KiCad lib_id.',
        parameters: {
            type: 'object',
            required: ['lib_id'],
            properties: {
                lib_id: { type: 'string', description: 'Library:Symbol ID (e.g. Device:R, RF_Module:ESP32-S3-WROOM-1).' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'], description: 'Detail level (default standard; summary returns compact pin count/names).' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_create_schematic',
        description: 'Create a new KiCad 9.0 project (.kicad_pro + .kicad_sch + kicad.json, optional .kicad_pcb) and load it immediately into the Circuit UI.',
        parameters: {
            type: 'object',
            properties: {
                project_name: { type: 'string', description: 'New project name (e.g. esp32_sensor_node). Stored under directory or default circuits folder.' },
                directory: { type: 'string', description: 'Optional parent folder where <directory>/<project_name>/ will be created.' },
                file_path: { type: 'string', description: 'Optional explicit target .kicad_sch path instead of project_name.' },
                paper: { type: 'string', enum: ['A4', 'A3'], description: 'Paper size (default A3).' },
                overwrite: { type: 'boolean', description: 'Set true to overwrite if file already exists.' },
                create_project: { type: 'boolean', description: 'Create sibling .kicad_pro project file if missing (default true).' },
                open_in_editor: { type: 'boolean', description: 'Open the created project in Circuit UI (default true).' },
                create_pcb: { type: 'boolean', description: 'Also create sibling .kicad_pcb board file (default false).' },
                board_width_mm: { type: 'number', description: 'Optional board width in mm when create_pcb=true.' },
                board_height_mm: { type: 'number', description: 'Optional board height in mm when create_pcb=true.' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_place_component',
        description: 'Place a symbol from local .kicad_sym libraries onto a 1.27mm-snapped schematic coordinate.',
        parameters: {
            type: 'object',
            required: ['file', 'lib_id', 'ref', 'value', 'x', 'y'],
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                lib_id: { type: 'string', description: 'KiCad library:symbol ID (e.g. Device:R).' },
                ref: { type: 'string', description: 'Reference designator (e.g. U1, R1, C1).' },
                value: { type: 'string', description: 'Component value (e.g. 10k, 100nF).' },
                x: { type: 'number', description: 'X coordinate in mm (snapped to 1.27mm).' },
                y: { type: 'number', description: 'Y coordinate in mm (snapped to 1.27mm).' },
                angle: { type: 'number', enum: [0, 90, 180, 270], description: 'Rotation degrees (0, 90, 180, 270).' },
                footprint: { type: 'string', description: 'Optional PCB footprint.' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_edit_component',
        description: 'Update properties, move/rotate, or delete a placed component in a .kicad_sch file.',
        parameters: {
            type: 'object',
            required: ['file', 'ref', 'action'],
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                ref: { type: 'string', description: 'Existing component reference (e.g. R1, U1).' },
                action: { type: 'string', enum: ['update', 'move_rotate', 'delete'], description: 'Operation to perform.' },
                x: { type: 'number', description: 'New X coordinate in mm.' },
                y: { type: 'number', description: 'New Y coordinate in mm.' },
                angle: { type: 'number', enum: [0, 90, 180, 270], description: 'New rotation angle in degrees.' },
                value: { type: 'string', description: 'Updated value.' },
                footprint: { type: 'string', description: 'Updated footprint.' },
                new_ref: { type: 'string', description: 'Renamed reference designator.' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_connect_wire',
        description: 'Route pin-to-pin wires, connect a pin to a net label, or add no-connect/label/wire/section headings & bounding boxes.',
        parameters: {
            type: 'object',
            required: ['file', 'mode'],
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                mode: {
                    type: 'string',
                    enum: ['pin_to_pin', 'pin_to_net', 'add_no_connect', 'add_label', 'add_wire', 'add_text', 'add_box', 'frame_block'],
                    description: 'pin_to_pin for local passive loops; pin_to_net for power/buses; frame_block for functional groups.'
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
                text: { type: 'string', description: 'Heading or label text for add_label / add_text.' },
                size: { type: 'number', description: 'Text height in mm for add_text (default 2.54).' },
                x: { type: 'number', description: 'X coordinate in mm (or box min X).' },
                y: { type: 'number', description: 'Y coordinate in mm (or box min Y).' },
                x2: { type: 'number', description: 'End X in mm (or box max X).' },
                y2: { type: 'number', description: 'End Y in mm (or box max Y).' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_run_erc',
        description: 'Execute official kicad-cli sch erc + structural health audit and return compact violations.',
        parameters: {
            type: 'object',
            properties: {
                sch_path: { type: 'string', description: 'Path to root .kicad_sch file.' },
                file: { type: 'string', description: 'Alias for sch_path.' },
                project_root: { type: 'string', description: 'Optional project root directory.' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'], description: 'summary=counts, standard=all errors + grouped warnings (default), full=all items.' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    }
];

export const PICO_TOOL_SEARCH_TOOL: ToolDefinition = {
    name: 'tool_search',
    description: 'Search specialized tools from sub-agents and connected MCP servers by keyword or namespace, returning parameter schemas for on-demand execution.',
    parameters: {
        type: 'object',
        required: ['query'],
        properties: {
            query: { type: 'string', description: 'Keyword matching tool name, description, or parameters (e.g. "pcb", "footprint", "drc", "export", "3d", "visualize").' },
            namespace: { type: 'string', description: 'Optional filter by namespace or server (e.g. "arc-pcb", "arc-3d", "pico").' },
            limit: { type: 'number', description: 'Max tools to return (default 8).' },
            compact: { type: 'boolean', description: 'Set true to return only name and description without full JSON schema.' }
        }
    },
    metadata: { category: 'DISCOVERY', mutating: false, parallelSafe: true }
};

export const PICO_USE_MCP_TOOL: ToolDefinition = {
    name: 'use_mcp_tool',
    description: 'Invoke specialized on-demand tools from configured MCP servers (arc-pcb for PCB layout/DRC/export, arc-3d for 3D visual inspection).',
    parameters: {
        type: 'object',
        required: ['server_name', 'tool_name', 'arguments'],
        properties: {
            server_name: {
                type: 'string',
                enum: ['arc-pcb', 'arc-3d', 'arc-stages', 'pico', 'arc-mcad', 'kicad'],
                description: 'Target MCP server name.'
            },
            tool_name: {
                type: 'string',
                description: 'Target MCP tool name (e.g. ecad_search_footprints, ecad_edit_pcb, ecad_run_drc, ecad_export, ecad_visualize, snip_ui, ecad_mcp_call).'
            },
            arguments: {
                type: 'object',
                description: 'Arguments JSON object matching the target tool schema.'
            }
        }
    },
    metadata: { category: 'PICO', mutating: false, parallelSafe: true }
};

export const PICO_DEEP_SEARCH_TOOL: ToolDefinition = {
    name: 'deep_web_search',
    description: 'PILLAR 1 — Primary Hardware Intelligence & Research Engine: Pass mode="circuit_design" with ONE clear, complete project requirement prompt (target ICs/modules, voltage rails, load currents, interfaces, protection). The tool automatically attaches our mission-critical datasheet-grounded hardware engineering system prompt (manufacturer datasheets, all dependent external passives, exact calculations, derating, KiCad 9 symbol IDs, PCB footprints, unused pin terminations, and complete pin-to-pin netlist) and returns a single token-efficient verified JSON blueprint in one shot. Then write others/circuit/kicad.json directly.',
    parameters: {
        type: 'object',
        required: ['query'],
        properties: {
            query: { type: 'string', description: 'Complete natural-language hardware requirement describing target ICs/modules, voltage/current rails, sensors/actuators, communication interfaces, and protection requirements.' },
            mode: { type: 'string', enum: ['circuit_design', 'circuit', 'general'], description: 'Use "circuit_design" (or "circuit") for new/edited schematic designs so the mission-critical datasheet-grounded circuit engineering prompt is attached and a complete verified JSON blueprint is returned.' }
        }
    },
    metadata: { category: 'PICO', mutating: false, parallelSafe: true }
};

export const PICO_DEEP_FETCH_TOOL: ToolDefinition = {
    name: 'deep_web_fetch',
    description: 'Fetches live technical documentation, hardware repository wikis, or engineering tutorials and extracts clean structured Markdown with tables and specifications.',
    parameters: {
        type: 'object',
        required: ['url'],
        properties: {
            url: { type: 'string', description: 'Target HTTP(S) URL.' },
            maxLength: { type: 'number', description: 'Maximum characters (default 25000).' }
        }
    },
    metadata: { category: 'PICO', mutating: false, parallelSafe: true }
};

export const PICO_DEFAULT_SCHEMATIC_TOOLS: ToolDefinition[] = [
    ...PICO_SCHEMATIC_TOOLS,
    PICO_TOOL_SEARCH_TOOL,
    PICO_USE_MCP_TOOL,
    PICO_DEEP_SEARCH_TOOL,
    PICO_DEEP_FETCH_TOOL
];

export const PICO_PCB_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_search_footprints',
        description: 'Search local KiCad .pretty footprint libraries by keyword.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Footprint keyword (e.g. 0603, SOIC-8, QFN-32, USB_C).' },
                max_results: { type: 'number', description: 'Max results (default 15).' },
                level: { type: 'string', enum: ['summary', 'full'], description: 'summary omits OS path strings (default).' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_edit_pcb',
        description: 'Create, sync netlist from schematic, add copper pours, or edit a .kicad_pcb board via KiCad bundled Python pcbnew.',
        parameters: {
            type: 'object',
            required: ['pcb_path', 'action'],
            properties: {
                pcb_path: { type: 'string', description: 'Path to .kicad_pcb file.' },
                action: {
                    type: 'string',
                    enum: [
                        'create_board', 'sync_from_schematic', 'compute_optimal_board_size', 'set_board_size', 'set_copper_layers',
                        'place_footprint', 'move_rotate_footprint', 'auto_place_board', 'apply_placement_plan',
                        'route_trace', 'route_net', 'autoroute', 'add_via',
                        'add_zone', 'add_keepout_zone', 'fill_zones', 'pour_empty_space_gnd_flood',
                        'place_silkscreen_refs', 'add_board_silkscreen', 'auto_silkscreen_and_3d_audit',
                        'set_design_rules', 'check_courtyards',
                        'lint_board', 'evaluate_stage_gate', 'auto_repair_board',
                        'render_layer_snapshots', 'export_fastfab_bundle', 'audit_evidence', 'inspect_pcb_ast_context',
                        'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json', 'lamina_check', 'lamina_review',
                    ],
                    description: 'PCB mutation or ARC AST verification/repair action.'
                },
                params: { type: 'object', description: 'Action params (sch_path, layers, width_mm, height_mm, ref, footprint_id, net_name, layer, x1_mm, y1_mm, x2_mm, y2_mm, drill_mm, clearance_mm, edge_inset_mm, stage).' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_run_drc',
        description: 'Execute official kicad-cli pcb drc (with schematic parity) and return compact violations.',
        parameters: {
            type: 'object',
            required: ['pcb_path'],
            properties: {
                pcb_path: { type: 'string', description: 'Path to .kicad_pcb file.' },
                project_root: { type: 'string', description: 'Optional project root directory.' },
                schematic_parity: { type: 'boolean', description: 'Check schematic-to-PCB parity (default true).' },
                dfm_profile: { type: 'string', enum: ['jlcpcb_2layer', 'jlcpcb_4layer', 'pcbway_standard'], description: 'Target fab DFM rules profile.' },
                level: { type: 'string', enum: ['summary', 'standard', 'full'], description: 'summary=counts, standard=all errors + grouped warnings (default), full=all items.' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_export',
        description: 'Export schematic/PCB fabrication & CAD artifacts via official kicad-cli.',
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
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    }
];

export const PICO_3D_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_visualize',
        description: 'Open/inspect 3D (.glb/.gltf), PCB (.kicad_pcb/.kicad_pro), or Schematic (.kicad_sch) views; find & tightly zoom to any part by ref (C1, U1) or part number/value/footprint; and orient the 3D camera using presets, azimuth/elevation degrees, or axis vectors.',
        parameters: {
            type: 'object',
            properties: {
                file: { type: 'string', description: 'Optional path to .glb/.gltf, .kicad_pro, .kicad_pcb, or .kicad_sch file.' },
                tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Target viewer tab.' },
                ref: { type: 'string', description: 'Component ref (e.g. C1, R1, U1) to highlight and frame.' },
                part_number: { type: 'string', description: 'Part number/value/footprint/lib_id to search and zoom onto.' },
                net: { type: 'string', description: 'Net name to trace and highlight across copper.' },
                from_ref: { type: 'string' },
                to_ref: { type: 'string' },
                sheet_index: { type: 'number' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                xray: { type: 'boolean' },
                preset: {
                    type: 'string',
                    enum: ['iso', 'iso_ne', 'iso_nw', 'iso_se', 'iso_sw', 'top', 'bottom', 'bottom_iso', 'front', 'back', 'left', 'right', 'edge_on']
                },
                azimuth_deg: { type: 'number' },
                elevation_deg: { type: 'number' },
                delta_azimuth_deg: { type: 'number' },
                delta_elevation_deg: { type: 'number' },
                axis: { description: 'Explicit camera axis direction.' },
                camera_position: { type: 'array', items: { type: 'number' } },
                target_position: { type: 'array', items: { type: 'number' } },
                zoom: { type: 'number' },
                distance: { type: 'number' },
                fit: { type: 'boolean' },
                focus_violation: { type: 'string', enum: ['erc', 'drc'] },
                violation_index: { type: 'number' },
                focus_coords: { type: 'array', items: { type: 'number' } },
                silent: { type: 'boolean' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'snip_ui',
        description: 'Silently capture single or multi-angle images of 3D (.glb/.gltf), PCB 2D, Schematic (by part_ref, part_number, camera angle/axis, or angles[] array — even in background), split pane, @ref, quadrant, or pixel rect.',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'Capture target: "circuit" (ECAD schematic/PCB/3D), "active_pane", etc.' },
                pane_id: { type: 'string' },
                ref: { type: 'string' },
                selector: { type: 'string' },
                file: { type: 'string' },
                ecad_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
                part_ref: { type: 'string' },
                part_number: { type: 'string' },
                net: { type: 'string' },
                xray: { type: 'boolean' },
                side: { type: 'string', enum: ['top', 'bottom', 'all'] },
                camera: { type: 'object' },
                angles: { type: 'array', items: { type: 'object' } },
                quadrant: { type: 'string' },
                rect: { type: 'object' },
                format: { type: 'string', enum: ['jpeg', 'png', 'webp'] },
                max_width: { type: 'number' },
                include_tree: { type: 'boolean' }
            }
        },
        metadata: { category: 'PICO', mutating: false, parallelSafe: true }
    },
    {
        name: 'ecad_mcp_call',
        description: 'Invoke any tool directly on the native kicad MCP server (arc-kicad-mcp).',
        parameters: {
            type: 'object',
            required: ['tool_name'],
            properties: {
                tool_name: { type: 'string', description: 'Exact MCP tool name.' },
                arguments: { type: 'object', description: 'Arguments JSON passed directly to the MCP tool.' }
            }
        },
        metadata: { category: 'PICO', mutating: true, parallelSafe: false }
    }
];

export const PICO_MCP_SERVERS = {
    'arc-pcb': {
        name: 'arc-pcb',
        description: 'KiCad PCB Layout, Routing & DFM Fabrication Server',
        tools: PICO_PCB_TOOLS
    },
    'arc-3d': {
        name: 'arc-3d',
        description: 'KiCad 3D Visualization, MCAD & Visual Inspection Server',
        tools: PICO_3D_TOOLS
    }
};

/**
 * Complete authentic 17-tool ECAD catalog matching legacy signatures & ToolBorrowingService.
 */
export const PICO_TOOLS: ToolDefinition[] = [
    PICO_SCHEMATIC_TOOLS[0], // ecad_check_dependencies
    PICO_SCHEMATIC_TOOLS[1], // ecad_workspace_state
    PICO_SCHEMATIC_TOOLS[2], // ecad_open_project
    PICO_SCHEMATIC_TOOLS[4], // ecad_search_symbols
    PICO_SCHEMATIC_TOOLS[5], // ecad_get_symbol_info
    PICO_PCB_TOOLS[0],       // ecad_search_footprints
    PICO_SCHEMATIC_TOOLS[3], // ecad_get_summary
    PICO_SCHEMATIC_TOOLS[10], // ecad_run_erc
    PICO_PCB_TOOLS[2],       // ecad_run_drc
    PICO_SCHEMATIC_TOOLS[6], // ecad_create_schematic
    PICO_SCHEMATIC_TOOLS[7], // ecad_place_component
    PICO_SCHEMATIC_TOOLS[8], // ecad_edit_component
    PICO_SCHEMATIC_TOOLS[9], // ecad_connect_wire
    PICO_PCB_TOOLS[1],       // ecad_edit_pcb
    PICO_PCB_TOOLS[3],       // ecad_export
    PICO_3D_TOOLS[2],        // ecad_mcp_call
    PICO_3D_TOOLS[0],        // ecad_visualize
    PICO_3D_TOOLS[1]         // snip_ui
];

export * from './pico/schematic/schematicStages';
export * from './pico/schematic/schematicTools';
export { getSchematicToolsForStage } from './pico/schematic/schematicTools';
export * from './pico/pcb/pcbStages';
export * from './pico/pcb/pcbTools';
export * from './pico/picoStageManager';
export * from './pico/schematic/harness';
