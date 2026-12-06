import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { handleEcadTool } from '../executor/handlers/ecadTools';

function registerEcadTool(
    toolName: string,
    description: string,
    properties: Record<string, any>,
    required: string[] = []
) {
    const schema: JSONSchema = { type: 'object', properties, required };
    const tool: ICopilotTool<any> = {
        toolName: toolName as ToolName,
        description,
        inputSchema: schema,
        async invoke(input: any): Promise<ToolResult> {
            try {
                const content = await handleEcadTool(toolName, input || {});
                return { content };
            } catch (e: any) {
                return { content: `Error executing ${toolName}: ${e?.message || e}`, isError: true };
            }
        },
    };
    ToolRegistry.registerTool(tool);
}

registerEcadTool(
    'ecad_check_dependencies',
    'Verify KiCad CLI, bundled Python pcbnew, libraries, and arc-kicad-mcp server readiness.',
    {
        title: { type: 'string' },
        level: { type: 'string', enum: ['summary', 'full'] },
    }
);

registerEcadTool(
    'ecad_workspace_state',
    'Inspect live Circuit UI state (opened project, active tab schematic/pcb_2d/pcb_3d, recent projects, storage folder) or switch the active Circuit tab.',
    {
        title: { type: 'string' },
        action: { type: 'string', enum: ['get', 'switch_tab'] },
        tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
        sheet_index: { type: 'number' },
        directory: { type: 'string' },
    },
    []
);

registerEcadTool(
    'ecad_open_project',
    'Open any KiCad project (.kicad_pro, .kicad_sch, .kicad_pcb, .glb, folder, or recent project name) directly in the Circuit UI.',
    {
        title: { type: 'string' },
        path: { type: 'string', description: 'Path to KiCad project folder or .kicad_pro/.kicad_sch/.kicad_pcb file, or recent project name.' },
        preferred_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
        sheet_index: { type: 'number' },
        level: { type: 'string', enum: ['summary', 'standard', 'full'] },
    },
    ['path']
);

registerEcadTool(
    'ecad_search_symbols',
    'Search local KiCad .kicad_sym libraries by keyword and optional category.',
    {
        title: { type: 'string' },
        query: { type: 'string' },
        category: { type: 'string' },
        max_results: { type: 'number' },
        level: { type: 'string', enum: ['summary', 'standard', 'full'] },
    },
    ['query']
);

registerEcadTool(
    'ecad_get_symbol_info',
    'Inspect full pins, pin numbers, coordinates, electrical types, and properties for a KiCad lib_id.',
    {
        title: { type: 'string' },
        lib_id: { type: 'string' },
        level: { type: 'string', enum: ['standard', 'full'] },
    },
    ['lib_id']
);

registerEcadTool(
    'ecad_search_footprints',
    'Search local KiCad .pretty footprint libraries by keyword.',
    {
        title: { type: 'string' },
        query: { type: 'string' },
        max_results: { type: 'number' },
        level: { type: 'string', enum: ['standard', 'full'] },
    },
    ['query']
);

registerEcadTool(
    'ecad_lookup_library',
    'Unified batched KiCad symbol + footprint search, pinout inspector, and BOM part verifier (queries[], lib_ids[], verify[]).',
    {
        query: { type: 'string' },
        queries: { type: 'array', items: { type: 'string' } },
        lib_id: { type: 'string' },
        lib_ids: { type: 'array', items: { type: 'string' } },
        verify: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    ref: { type: 'string' },
                    lib_id: { type: 'string' },
                    footprint: { type: 'string' },
                    pins: { type: 'array', items: { type: 'string' } },
                },
            },
        },
        kind: { type: 'string', enum: ['both', 'symbol', 'footprint'] },
        type: { type: 'string', enum: ['both', 'symbol', 'footprint'] },
        include_pins: { type: 'boolean' },
        category: { type: 'string' },
        max_results: { type: 'number' },
    }
);

registerEcadTool(
    'ecad_get_summary',
    'Inspect schematic counts, layout bounds, structural health audit, components/pins (filterable by ref or refs[]), or PCB board info.',
    {
        title: { type: 'string' },
        file: { type: 'string', description: 'Path to .kicad_sch file.' },
        pcb_path: { type: 'string', description: 'Optional path to .kicad_pcb file.' },
        include_nets: { type: 'boolean' },
        level: { type: 'string', enum: ['summary', 'pins', 'full'] },
        ref: { type: 'string', description: 'Optional component reference filter (e.g. U1).' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Batch filter up to 40 component refs.' },
    }
);

registerEcadTool(
    'ecad_run_erc',
    'Execute official kicad-cli sch erc (with optional auto_repair: true for one-shot lint+repair+ERC) and return deduplicated violations.',
    {
        title: { type: 'string' },
        sch_path: { type: 'string' },
        file: { type: 'string' },
        project_root: { type: 'string' },
        auto_repair: { type: 'boolean', description: 'Run lint+auto-repair+label polish before ERC in one call.' },
        level: { type: 'string', enum: ['summary', 'standard', 'full'] },
    }
);

registerEcadTool(
    'ecad_run_drc',
    'Execute official kicad-cli pcb drc (with schematic parity) and return deduplicated violations.',
    {
        title: { type: 'string' },
        pcb_path: { type: 'string' },
        project_root: { type: 'string' },
        schematic_parity: { type: 'boolean' },
        level: { type: 'string', enum: ['summary', 'standard', 'full'] },
    },
    ['pcb_path']
);

registerEcadTool(
    'ecad_create_schematic',
    'Create a new KiCad 9.0 project (.kicad_pro + .kicad_sch + kicad.json, optional .kicad_pcb) and load it into the Circuit UI.',
    {
        title: { type: 'string' },
        project_name: { type: 'string' },
        directory: { type: 'string' },
        file_path: { type: 'string' },
        paper: { type: 'string', enum: ['A4', 'A3'] },
        overwrite: { type: 'boolean' },
        create_project: { type: 'boolean' },
        create_pcb: { type: 'boolean' },
        open_in_editor: { type: 'boolean' },
        board_width_mm: { type: 'number' },
        board_height_mm: { type: 'number' },
    },
    []
);

registerEcadTool(
    'ecad_place_component',
    'Place a symbol from local .kicad_sym libraries onto a 1.27mm-snapped schematic coordinate.',
    {
        title: { type: 'string' },
        file: { type: 'string' },
        lib_id: { type: 'string' },
        ref: { type: 'string' },
        value: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        angle: { type: 'number' },
        footprint: { type: 'string' },
    },
    ['file', 'lib_id', 'ref', 'value', 'x', 'y']
);

registerEcadTool(
    'ecad_edit_component',
    'Update properties, move/rotate, or delete a placed component in a .kicad_sch file.',
    {
        title: { type: 'string' },
        file: { type: 'string' },
        ref: { type: 'string' },
        action: { type: 'string', enum: ['update', 'move_rotate', 'delete'] },
        x: { type: 'number' },
        y: { type: 'number' },
        angle: { type: 'number' },
        value: { type: 'string' },
        footprint: { type: 'string' },
        new_ref: { type: 'string' },
    },
    ['file', 'ref', 'action']
);

registerEcadTool(
    'ecad_connect_wire',
    'Route pin-to-pin wires, connect pins to net labels, add no-connect/label/wire, or add functional-block heading text/frame box.',
    {
        title: { type: 'string' },
        file: { type: 'string' },
        mode: { type: 'string', enum: ['pin_to_pin', 'pin_to_net', 'add_no_connect', 'add_label', 'add_wire', 'add_text', 'add_box', 'frame_block'] },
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
        x: { type: 'number' },
        y: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        angle: { type: 'number' },
        size: { type: 'number' },
    },
    ['file', 'mode']
);

registerEcadTool(
    'ecad_edit_pcb',
    'Create, sync netlist from schematic, or edit/batch-edit (action="batch", steps[]) a .kicad_pcb board using KiCad pcbnew API.',
    {
        title: { type: 'string' },
        pcb_path: { type: 'string' },
        action: {
            type: 'string',
            enum: [
                'batch', 'create_board', 'sync_from_schematic', 'compute_optimal_board_size', 'set_board_size', 'set_copper_layers',
                'place_footprint', 'move_rotate_footprint', 'auto_place_board', 'apply_placement_plan',
                'route_trace', 'route_net', 'autoroute', 'chamfer_traces', 'gloss_routes', 'add_teardrops', 'add_via',
                'add_zone', 'add_keepout_zone', 'fill_zones', 'pour_empty_space_gnd_flood',
                'place_silkscreen_refs', 'add_board_silkscreen', 'auto_silkscreen_and_3d_audit',
                'set_design_rules', 'check_courtyards',
                'lint_board', 'evaluate_stage_gate', 'auto_repair_board',
                'render_layer_snapshots', 'export_fastfab_bundle', 'audit_evidence', 'inspect_pcb_ast_context',
                'get_pcb_engines', 'decompile_pcb_json', 'sync_pcb_json', 'lamina_check', 'lamina_review',
                'get_stackup', 'summarize_net_copper', 'summarize_vias', 'summarize_board_sections', 'inspect_spatial_map', 'shrink_board_outline', 'run_pcb_script', 'backannotate_footprints',
                'route_diff_pair', 'get_ratsnest', 'query_traces', 'delete_traces', 'check_clearance', 'set_layer_constraints',
            ],
        },
        params: { type: 'object' },
        steps: { type: 'array', items: { type: 'object' }, description: 'For action="batch": up to 20 ordered { action, params? } steps.' },
    },
    ['pcb_path', 'action']
);

registerEcadTool(
    'ecad_export',
    'Export one or multiple (targets[]) schematic/PCB fabrication artifacts (sch_svg, sch_pdf, netlist, pcb_svg, pcb_glb, step, bom_csv, pos_csv, gerbers, drill) via kicad-cli.',
    {
        title: { type: 'string' },
        target: { type: 'string', enum: ['sch_svg', 'sch_pdf', 'netlist', 'pcb_svg', 'pcb_glb', 'step', 'bom_csv', 'pos_csv', 'gerbers', 'drill'] },
        targets: { type: 'array', items: { type: 'string' }, description: 'Batch export up to 10 artifact targets in one call.' },
        project_root: { type: 'string' },
        sch_path: { type: 'string' },
        pcb_path: { type: 'string' },
        output_dir: { type: 'string' },
        layers: { type: 'array', items: { type: 'string' } },
    }
);

registerEcadTool(
    'ecad_mcp_call',
    'Invoke any tool directly on the native kicad MCP server (arc-kicad-mcp).',
    {
        title: { type: 'string' },
        tool_name: { type: 'string' },
        arguments: { type: 'object' },
    },
    ['tool_name']
);

registerEcadTool(
    'ecad_visualize',
    'Pico-exclusive 3D/PCB/Schematic visual inspection tool: open any .glb/.gltf or KiCad file; find/filter components on Top or Bottom layers or by category ("capacitor", "resistor") or ref/part_number; toggle 3D Spotlight (dim others), Transparent/X-Ray mesh, and Show/Hide parts; isolate ANY 2D KiCad layer (F.Cu, B.Cu, In1.Cu, F.Mask, F.SilkS, F.CrtYd, etc.) or Separate/Shift/3D-stack mode; frame schematic/PCB parts with surroundings; and optionally capture single or multi-angle screenshots.',
    {
        title: { type: 'string' },
        file: { type: 'string', description: 'Optional path to .glb/.gltf, .kicad_pro, .kicad_pcb, or .kicad_sch file to open directly.' },
        project_path: { type: 'string' },
        tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
        ref: { type: 'string' },
        part: { type: 'string', description: 'Part number, value, footprint, lib_id, or category ("capacitor", "resistor", "ESP32-S3", "100nF").' },
        part_number: { type: 'string' },
        net: { type: 'string' },
        from_ref: { type: 'string' },
        to_ref: { type: 'string' },
        sheet_index: { type: 'number' },
        side: { type: 'string', enum: ['top', 'bottom', 'all'], description: 'Filter/focus Top or Bottom side components and 2D side view.' },
        transparent: { type: 'boolean', description: '3D Transparent/X-Ray mode to see internal copper layers, vias, and through-board parts.' },
        xray: { type: 'boolean', description: 'Alias for transparent mode.' },
        spotlight: { type: 'boolean', description: 'Dim surrounding board/parts so focused component stands out.' },
        dim_others: { type: 'boolean', description: 'Alias for spotlight dimming.' },
        show_parts: { type: 'boolean', description: 'Show or hide 3D component body meshes.' },
        layers: { type: 'array', items: { type: 'string' }, description: 'Specific KiCad 2D layer names to isolate/show (e.g. ["F.Cu", "In1.Cu", "F.CrtYd"]).' },
        layer: { type: 'string', description: 'Single KiCad layer name to inspect (e.g. "B.Mask", "F.SilkS", "In2.Cu").' },
        isolate_layer: { type: 'string', description: 'Alias for layer: show only this KiCad layer.' },
        layer_mode: { type: 'string', enum: ['all', 'shift', 'separate'], description: '2D PCB view mode: overlay all layers, solo shift cycle, or separate stacked layer cards.' },
        shift_index: { type: 'number' },
        stack_3d: { type: 'boolean' },
        surroundings: { type: 'number', description: 'Framing multiplier around focused component (>1 shows wider traces/wires/labels; default 1).' },
        camera: { type: 'object', description: 'Optional camera overrides { preset?, azimuth_deg?, elevation_deg?, axis?, zoom?, distance?, surroundings? }.' },
        preset: { type: 'string', enum: ['iso', 'iso_ne', 'iso_nw', 'iso_se', 'iso_sw', 'top', 'bottom', 'bottom_iso', 'front', 'back', 'left', 'right', 'edge_on'] },
        azimuth_deg: { type: 'number', description: '3D horizontal orbit azimuth angle in degrees (0=+X, 90=+Z, 180=-X, -90=-Z).' },
        elevation_deg: { type: 'number', description: '3D vertical elevation angle in degrees (+90=top +Y, 0=horizon, -90=bottom -Y).' },
        delta_azimuth_deg: { type: 'number' },
        delta_elevation_deg: { type: 'number' },
        axis: { description: 'Explicit camera view axis direction vector [x,y,z] or cardinal axis "+x"|"-x"|"+y"|"-y"|"+z"|"-z".' },
        camera_position: { type: 'array', items: { type: 'number' }, description: 'Explicit 3D camera world position [x,y,z].' },
        target_position: { type: 'array', items: { type: 'number' }, description: 'Explicit 3D look-at target [x,y,z].' },
        up: { type: 'array', items: { type: 'number' } },
        zoom: { type: 'number', description: 'Zoom multiplier (>1 zooms tighter on component/target).' },
        distance: { type: 'number' },
        fit: { type: 'boolean' },
        flip: { type: 'boolean' },
        rotate_deg: { type: 'number' },
        capture: { type: 'boolean', description: 'If true, silently captures and attaches screenshot image(s) in the same call.' },
        angles: { type: 'array', items: { type: 'object' }, description: 'Capture multiple 3D camera angles in one call (max 6).' },
        max_width: { type: 'integer' },
        animate: { type: 'boolean' },
        silent: { type: 'boolean' },
    }
);

registerEcadTool(
    'snip_ui',
    'Silently capture single or multi-angle screenshots of 3D (.glb/.gltf with spotlight/transparent), PCB 2D (specific KiCad layer(s) or separate mode), Schematic (component + surroundings), split pane, widget @ref, quadrant, or pixel rect without showing crop UI.',
    {
        title: { type: 'string' },
        target: { type: 'string' },
        pane_id: { type: 'string' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        file: { type: 'string', description: 'Optional .glb/.gltf or KiCad file to open & capture silently.' },
        project_path: { type: 'string' },
        ecad_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'] },
        part_ref: { type: 'string', description: 'Part reference designator (e.g. U1) to focus & zoom before capture.' },
        part_number: { type: 'string', description: 'Part number / value / footprint / category to locate, focus, and capture.' },
        part: { type: 'string' },
        net: { type: 'string' },
        xray: { type: 'boolean' },
        transparent: { type: 'boolean' },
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
        sheet_index: { type: 'number' },
        camera: {
            type: 'object',
            description: '3D/2D camera pose before capture: { preset?, azimuth_deg?, elevation_deg?, axis?, camera_position?, target_position?, zoom?, distance?, surroundings?, fit? }',
        },
        angles: {
            type: 'array',
            description: 'Capture multiple 3D/ECAD camera angles in one call (max 6): [{ preset?, azimuth_deg?, elevation_deg?, axis?, zoom? }]',
            items: { type: 'object' },
        },
        quadrant: { type: 'string', enum: ['full', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-half', 'bottom-half', 'left-half', 'right-half', 'center'] },
        rect: {
            type: 'object',
            properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                width: { type: 'number' },
                height: { type: 'number' },
                normalized: { type: 'boolean' },
            },
        },
        format: { type: 'string', enum: ['jpeg', 'png', 'webp'] },
        max_width: { type: 'integer' },
        include_tree: { type: 'boolean' },
    }
);

registerEcadTool(
    'pico_switch_mode',
    'Switch PICO between orchestrator, schematic, or pcb subsystems (and optional stage_1..stage_5), set operating_mode (write|readonly|manufacturing), or enable lazy toolset groups.',
    {
        target_mode: { type: 'string', enum: ['schematic', 'pcb', 'orchestrator'] },
        stage: { type: 'string', description: 'Optional stage ID (e.g. stage_1_board_sync_dfm..stage_5_verification_drc_export).' },
        operating_mode: { type: 'string', enum: ['write', 'readonly', 'manufacturing'], description: 'Default-deny mutation safety lock.' },
        enable_toolsets: { type: 'array', items: { type: 'string' }, description: 'Unlock optional toolset groups: copper_census, backannotate, autoroute_selective, proof_verify, diff_pair_tune, trace_edit, layer_constraints.' },
        disable_toolsets: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' },
    },
    ['target_mode']
);

registerEcadTool(
    'pico_load_skill',
    'Load SKILL.md manual, empirical corpus rules, LINT_001-014 specs, and hard quality gates for schematic or pcb stages.',
    {
        subsystem: { type: 'string', enum: ['schematic', 'pcb'] },
        stage: { type: 'string', description: 'Optional stage ID filter.' },
    },
    ['subsystem']
);

registerEcadTool(
    'ecad_research_supporting_components',
    'Research Step: resolve architecture/subsystem supporting components (0.1uF/10uF decoupling, RC switch debounce, reset/boot networks, crystal load caps, I2C/1-Wire pull-ups, USB-C CC, level shifters, flyback diodes) and audit .kicad_sch gaps.',
    {
        architectures: { type: 'array', items: { type: 'string' }, description: 'MCU/SoC families (stm32, esp32, rp2040, avr, nrf52).' },
        subsystems: { type: 'array', items: { type: 'string' }, description: 'Subsystems/interfaces (decoupling, switch, debounce, reset, crystal, i2c, spi, uart, onewire, usb_c, can, rs485, led, mosfet, relay, ldo, buck, adc).' },
        requirements: { type: 'string', description: 'Free-form circuit requirement prompt.' },
        sch_path: { type: 'string', description: 'Optional existing .kicad_sch path to audit for missing/mismatched supporting parts.' },
        vcc_v: { type: 'number', description: 'Nominal logic supply voltage (default 3.3V).' },
        debounce_ms: { type: 'number', description: 'Switch debounce window in ms.' },
        crystal_cl_pf: { type: 'number', description: 'Crystal datasheet CL in pF.' },
        i2c_speed_khz: { type: 'number', description: 'I2C clock speed in kHz.' },
    },
    []
);

registerEcadTool(
    'ecad_calculate_power_envelope',
    'Compute deterministic Stage 1 power-rail envelope: 200% surge margin, IPC-2152 trace width, decoupling target impedance Z_target, and bulk + MLCC capacitor bank sizing.',
    {
        i_rated_a: { type: 'number', description: 'Steady-state rated rail current in Amperes.' },
        v_rail_v: { type: 'number', description: 'Nominal DC rail voltage in Volts.' },
        load_step_max_a: { type: 'number', description: 'Peak transient load step current (A).' },
        load_step_dt_us: { type: 'number', description: 'Transient rise time in microseconds.' },
        response_window_us: { type: 'number', description: 'Regulator control-loop response window in microseconds.' },
        max_droop_pct: { type: 'number', description: 'Maximum allowable voltage droop percentage.' },
        copper_oz: { type: 'number', enum: [1, 2], description: 'Copper weight in oz/ft^2.' },
    },
    ['i_rated_a', 'v_rail_v']
);

registerEcadTool(
    'ecad_get_schematic_ast',
    'Extract full schematic AST inventory: placed symbols, coordinates, pin-to-net connectivity, wire junctions, and unannotated/dangling net diagnostics.',
    {
        sch_path: { type: 'string', description: 'Absolute path to .kicad_sch file.' },
        include_nets: { type: 'boolean', description: 'Include full pin-to-net adjacency map (default true).' },
        ref: { type: 'string', description: 'Optional component designator filter (e.g. U1).' },
    },
    ['sch_path']
);

registerEcadTool(
    'ecad_manage_component',
    'Inspect or mutate KiCad Symbol Properties by ref or UUID (fetch | batch_fetch | write | batch_write | delete | batch_delete), auto-syncing kicad.json. Supports at_mm, dx_grid, dy_grid, dx_mm, dy_mm, angle, rotate_deg, mirror, and move_wires.',
    {
        file: { type: 'string' },
        action: { type: 'string', enum: ['fetch', 'batch_fetch', 'write', 'batch_write', 'delete', 'batch_delete'] },
        target: { type: 'string' },
        targets: { type: 'array', items: { type: 'string' } },
        dx_grid: { type: 'number' },
        dy_grid: { type: 'number' },
        dx_mm: { type: 'number' },
        dy_mm: { type: 'number' },
        angle: { type: 'number' },
        rotate_deg: { type: 'number' },
        patch: { type: 'object' },
        updates: { type: 'array', items: { type: 'object' } },
    },
    ['action']
);

registerEcadTool(
    'ecad_manage_layout',
    'Spatial KiCad layout, multi-sheet & block manager: inspect_layout, list_structure, move_group, move_label, move_wire, add_sheet, edit_sheet, rename_sheet, delete_sheet, add_block, edit_block, rename_block, delete_block, move_block, tidy_labels, or batch (operations[]). Supports dx_grid/dy_grid nudging on the 50-mil grid.',
    {
        file: { type: 'string' },
        action: {
            type: 'string',
            enum: [
                'inspect_layout', 'list_structure', 'move_group', 'move_label', 'move_wire',
                'add_sheet', 'edit_sheet', 'rename_sheet', 'delete_sheet',
                'add_block', 'edit_block', 'rename_block', 'delete_block', 'move_block',
                'tidy_labels', 'batch'
            ]
        },
        refs: { type: 'array', items: { type: 'string' } },
        block_id: { type: 'string' },
        new_block_id: { type: 'string' },
        dx_grid: { type: 'number' },
        dy_grid: { type: 'number' },
        dx_mm: { type: 'number' },
        dy_mm: { type: 'number' },
        net_name: { type: 'string' },
        label_text: { type: 'string' },
        at_mm: { type: 'array', items: { type: 'number' } },
        angle: { type: 'number' },
        sheet_id: { type: 'string' },
        new_sheet_id: { type: 'string' },
        target_sheet_id: { type: 'string' },
        move_blocks_to: { type: 'string' },
        title: { type: 'string' },
        filename: { type: 'string' },
        paper: { type: 'string' },
        row: { type: 'number' },
        ports: { type: 'array', items: { type: 'object' } },
        add_ports: { type: 'array', items: { type: 'object' } },
        remove_ports: { type: 'array', items: { type: 'string' } },
        bounds: { type: 'array', items: { type: 'number' } },
        power_flags: { type: 'array', items: { type: 'string' } },
        notes: { type: 'array', items: { type: 'string' } },
        operations: { type: 'array', items: { type: 'object' } },
    },
    ['action']
);
