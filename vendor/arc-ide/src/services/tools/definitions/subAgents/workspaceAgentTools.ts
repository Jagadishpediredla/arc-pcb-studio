import { StoredToolDefinition } from '../../toolDirectoryService';
import { SPECIALIST_TOOL_CATALOG } from '../../../agents/specialists/specialistToolCatalog';
import knowledgeTools from '../../../../../src-tauri/resources/mcp/knowledge-tools.json';

export const AUTHENTIC_OFFICE_TOOLS: StoredToolDefinition[] = SPECIALIST_TOOL_CATALOG.OFFICE.map((t) => ({
    name: t.name,
    namespace: 'sub_agent:office',
    description: t.description,
    parameters: (t.parameters || { type: 'object', properties: {} }) as any,
    category: (t.metadata as any)?.category || 'OFFICE'
}));

export const AUTHENTIC_KNOWLEDGE_TOOLS: StoredToolDefinition[] = knowledgeTools.map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema as StoredToolDefinition['parameters'],
    namespace: 'mcp:knowledge',
    category: 'KNOWLEDGE',
}));

export const AUTHENTIC_MEDIA_TOOLS: StoredToolDefinition[] = [
    {
        name: 'video_probe',
        namespace: 'mcp:media',
        description: 'Inspect video duration, resolution, fps, streams, and metadata from local files (via ffprobe) or online web pages (via browser <video>).',
        parameters: {
            type: 'object',
            required: ['title', 'video_path'],
            properties: {
                title: { type: 'string', description: 'Brief 2-5 word action summary' },
                video_path: { type: 'string', description: 'Local video file or web URL' }
            }
        },
        category: 'MEDIA'
    },
    {
        name: 'video_scenes',
        namespace: 'mcp:media',
        description: 'Detect scene-change cuts and key event transitions in video using ffmpeg scene detection filter. Returns timestamp array.',
        parameters: {
            type: 'object',
            required: ['title', 'video_path'],
            properties: {
                title: { type: 'string', description: 'Brief 2-5 word action summary' },
                video_path: { type: 'string', description: 'Local path to video file' },
                threshold: { type: 'number', description: 'Sensitivity: 0.1 to 0.4 (default 0.25)' },
                max_scenes: { type: 'integer', description: 'Max cuts to return (default 25)' }
            }
        },
        category: 'MEDIA'
    },
    {
        name: 'video_contact_sheet',
        namespace: 'mcp:media',
        description: 'Composite multiple video timestamps into 1 single tiled image contact sheet (e.g. 3x3 grid = 9 frames). Supports start_time/end_time for slow-motion high-speed window sampling.',
        parameters: {
            type: 'object',
            required: ['title', 'video_path'],
            properties: {
                title: { type: 'string', description: 'Brief 2-5 word action summary' },
                video_path: { type: 'string', description: 'Local file path or web URL' },
                grid: { type: 'string', enum: ['2x2', '3x3', '4x3'], description: 'Tiling grid layout' },
                start_time: { type: 'number', description: 'Optional start offset in seconds for window sampling' },
                end_time: { type: 'number', description: 'Optional end offset in seconds for window sampling' },
                timestamps: { type: 'array', items: { type: 'number' }, description: 'Specific timestamp offsets in seconds' },
                output_path: { type: 'string', description: 'Destination image path' }
            }
        },
        category: 'MEDIA'
    },
    {
        name: 'video_frame',
        namespace: 'mcp:media',
        description: 'Extract high-resolution image frames at a specific millisecond timestamp or across a slow-motion/high-speed time range, with optional region-of-interest (ROI) crop.',
        parameters: {
            type: 'object',
            required: ['title', 'video_path'],
            properties: {
                title: { type: 'string', description: 'Brief 2-5 word action summary' },
                video_path: { type: 'string', description: 'Local path or web URL' },
                timestamp: { type: ['string', 'number'], description: "Target time offset in seconds, milliseconds ('12450ms'), or timecode ('00:01:24.450'). Required unless start_time and end_time are provided." },
                start_time: { type: 'number', description: 'Optional start offset in seconds for range/slow-motion burst capture' },
                end_time: { type: 'number', description: 'Optional end offset in seconds for range/slow-motion burst capture' },
                fps: { type: 'number', description: 'Sample rate (frames per second) for range burst capture. Default: 10' },
                crop_roi: {
                    type: 'object',
                    required: ['x', 'y', 'width', 'height'],
                    properties: {
                        x: { type: 'integer' },
                        y: { type: 'integer' },
                        width: { type: 'integer' },
                        height: { type: 'integer' }
                    }
                },
                output_path: { type: 'string', description: 'Destination image path or directory' }
            }
        },
        category: 'MEDIA'
    }
];


export const AUTHENTIC_UI_NAVIGATION_TOOLS: StoredToolDefinition[] = [
    {
        name: 'search_ui',
        namespace: 'mcp:arc-ui-navigation',
        category: 'UI Navigation',
        description: 'Universal UI discovery across ARC IDE (Header, Sidebar, Dock, active/background/unmounted panes, modals, settings, and iframes). Returns @eN refs, exact location breadcrumbs, and ready-to-execute ARC action parameters.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Optional filter keyword for UI buttons, inputs, surfaces, or controls' },
                category: { type: 'string', enum: ['all', 'workspace_panes', 'subcomponents', 'modals', 'settings', 'chat_controls', 'live_dom'], description: 'Optional category filter' },
                scope: { type: 'string', description: 'Inspect specific scope live DOM: "active", "all", "header", "sidebar", "dock", "tile:<id>", "pane:<id>", "modal", "workspace", or CSS selector' },
                include_dom: { type: 'boolean', description: 'Include live interactive control refs (@e1..) in output (default true)' },
                include_background: { type: 'boolean', description: 'Include background display:none and matching unmounted tiles in live discovery' },
                include_bounds: { type: 'boolean', description: 'Include compact @x,y,w,h screen coordinates per control for pointer targeting' },
                include_locations: { type: 'boolean', description: 'Include UI location breadcrumb per control (auto-enabled when query is provided)' },
                include_actions: { type: 'boolean', description: 'Include ready-to-execute ACT={...} parameter payloads for ARC.uiAction / <ui-nav> buttons' },
                include_scrollables: { type: 'boolean', description: 'List scrollable containers and current/max scroll offsets' },
                limit: { type: 'integer', description: 'Max items returned per section for token efficiency (default 20, max 60)' }
            }
        }
    },
    {
        name: 'ui_action',
        namespace: 'mcp:arc-ui-navigation',
        category: 'UI Navigation',
        description: 'Execute single or chained scripted UI operations: open Command Panel + file/line, locate & spotlight controls, open/close/split tiles, open modals/settings, full mouse/pointer controls (click, right_click, dblclick, hover, drag, scroll, wheel, zoom), fill inputs, toggle, press keys, or operate background tiles silently.',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'Target surface ID/alias (e.g. "circuit", "screen", "settings-hardware") or control label' },
                action: { type: 'string', description: 'Operation: navigate, locate, highlight, open, open_tile, close_tile, split_pane, click, dblclick, right_click, middle_click, hover, mouse_move, mouse_down, mouse_up, drag, scroll, wheel, zoom, fill, set, select, toggle, check, uncheck, focus, press_key, read_value, wait_for' },
                ref: { type: 'string', description: 'Short element ref from search_ui (e.g. "@e3")' },
                selector: { type: 'string', description: 'CSS selector (supports "iframe >>> innerSelector")' },
                label: { type: 'string', description: 'Accessible button/input label for fallback resolution or spotlight badge' },
                location: { type: 'string', description: 'Human-readable UI location breadcrumb for spotlight badge' },
                x: { type: 'number', description: 'Screen or element X coordinate (pixels or normalized 0..1)' },
                y: { type: 'number', description: 'Screen or element Y coordinate (pixels or normalized 0..1)' },
                to_x: { type: 'number', description: 'Drag destination X coordinate' },
                to_y: { type: 'number', description: 'Drag destination Y coordinate' },
                dx: { type: 'number', description: 'Horizontal delta for drag/scroll/wheel' },
                dy: { type: 'number', description: 'Vertical delta for drag/scroll/wheel' },
                normalized: { type: 'boolean', description: 'Treat x/y as normalized 0..1 viewport/element fraction' },
                to_ref: { type: 'string', description: 'Drag destination @eN element ref' },
                to_selector: { type: 'string', description: 'Drag destination CSS selector' },
                button: { type: 'string', enum: ['left', 'middle', 'right'], description: 'Mouse button for click/drag/down/up' },
                modifiers: { type: 'object', description: 'Keyboard modifiers: { ctrl?, shift?, alt?, meta? }' },
                direction: { type: 'string', description: 'Scroll direction ("up"|"down"|"left"|"right"|"top"|"bottom") or split direction' },
                amount: { type: 'number', description: 'Scroll step pixels (default 320)' },
                zoom: { type: 'number', description: 'Zoom scale multiplier (>1 zooms in, <1 zooms out)' },
                sub_component: { type: 'string', description: 'Optional subcomponent (e.g. "ecad_pcb_2d", "serial_tab")' },
                value: { description: 'Value for fill/select/scroll/zoom/press_key/wait_ms' },
                pane_id: { type: 'string', description: 'Optional target split pane ID' },
                panel: { type: 'string', description: 'Optional HTML control panel filename' },
                tab: { type: 'string', description: 'Optional tab name for modal/tile' },
                open_file: { type: 'string', description: 'File path to open in Source editor (auto-opens Command Panel)' },
                line: { type: 'integer', description: 'Optional 1-indexed line number to scroll to in open_file' },
                highlight: { type: 'boolean', description: 'Visually spotlight the target control in DOM' },
                silent: { type: 'boolean', description: 'If true, mount/operate background tiles without switching visible UI or opening Command Panel' },
                steps: {
                    type: 'array',
                    description: 'Chained scripted steps executed sequentially in one turn: [{ action, target?, ref?, selector?, label?, open_file?, line?, x?, y?, dx?, dy?, value?, wait_ms?, silent? }]',
                    items: { type: 'object' }
                },
                return_snapshot: { type: 'boolean', description: 'Return updated compact @eN control refs after execution' },
                stop_on_error: { type: 'boolean', description: 'Stop chained steps on first failure (default true)' }
            }
        }
    },
    {
        name: 'snip_ui',
        namespace: 'mcp:arc-ui-navigation',
        category: 'UI Navigation',
        description: 'Silently capture an image (or multi-angle 3D captures) of the full screen/workspace, any Command Panel tile (even background or unmounted), 3D/PCB/Schematic by part_number/camera angle, split pane, element @ref, selector, quadrant, or pixel rect without showing crop UI.',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'Capture target: "active_pane" (default), "command_panel", "workspace", "screen", "modal", "sidebar", or any TileId ("circuit", "control", "code", "terminal", "hardware", "tools", "office", etc.)' },
                pane_id: { type: 'string', description: 'Optional specific split pane ID' },
                ref: { type: 'string', description: 'Optional @eN element ref (or ECAD part ref when capturing circuit)' },
                selector: { type: 'string', description: 'Optional CSS selector to capture a specific element' },
                file: { type: 'string', description: 'Optional .glb/.gltf or KiCad file to load silently before capture' },
                ecad_tab: { type: 'string', enum: ['schematic', 'pcb_2d', 'pcb_3d'], description: 'Optional ECAD tab canvas filter' },
                part_ref: { type: 'string', description: 'Optional ECAD part reference (U1, C5) to tightly zoom onto' },
                part_number: { type: 'string', description: 'Optional ECAD part number / value / footprint to locate & zoom onto' },
                camera: { type: 'object', description: 'Optional ECAD 3D/2D camera spec: { preset?, azimuth_deg?, elevation_deg?, axis?, zoom?, distance? }' },
                angles: { type: 'array', items: { type: 'object' }, description: 'Capture multiple 3D/ECAD camera angles in one call (max 6)' },
                quadrant: { type: 'string', enum: ['full', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-half', 'bottom-half', 'left-half', 'right-half', 'center'], description: 'Capture region slice (default "full")' },
                rect: {
                    type: 'object',
                    description: 'Explicit pixel or normalized (0..1) crop box { x, y, width, height, normalized? }',
                    properties: {
                        x: { type: 'number' },
                        y: { type: 'number' },
                        width: { type: 'number' },
                        height: { type: 'number' },
                        normalized: { type: 'boolean' }
                    }
                },
                format: { type: 'string', enum: ['jpeg', 'png', 'webp'], description: 'Image format (default "jpeg")' },
                max_width: { type: 'integer', description: 'Max image width in px for token efficiency (default 1200)' },
                include_tree: { type: 'boolean', description: 'Also return compact @eN controls of the captured target' }
            }
        }
    }
];

export const AUTHENTIC_MCAD_TOOLS: StoredToolDefinition[] = [
    {
        name: 'mcad_project',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Consolidated 3D Product Project Manager stored under canonical root ~/.arc/products/<product_name>/ (isolated from ~/.arc/projects/ and ~/.arc/circuits/). Supports create, open, list, delete, Level 1 summary, Level 2 get_component, upsert_component, set_parameters, link_pcb, checkpoint, restore, diff & advance_stage.',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: {
                    type: 'string',
                    enum: [
                        'create', 'open', 'list', 'summary', 'get_component',
                        'upsert_component', 'remove_component', 'set_parameters',
                        'link_pcb', 'checkpoint', 'restore', 'diff', 'advance_stage', 'delete',
                    ],
                },
                project_dir: { type: 'string', description: 'Project folder path (required for all actions except create/list).' },
                name: { type: 'string', description: 'Project or component name.' },
                description: { type: 'string' },
                project_type: { type: 'string', enum: ['auto', 'enclosure', 'mechanical', 'assembly'] },
                process: { type: 'string', enum: ['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'] },
                material: { type: 'string' },
                pcb_path: { type: 'string', description: 'Linked .kicad_pcb file path.' },
                pcb_step_path: { type: 'string', description: 'Optional linked PCB .step file path.' },
                component_id: { type: 'string', description: 'Component ID (e.g. base, cover, mounting_posts, connector_panel, brackets).' },
                script: { type: 'string', description: 'build123d Python script defining build(params, pcb, deps) or result.' },
                role: { type: 'string' },
                operation: { type: 'string', enum: ['part', 'fuse', 'cut', 'intersect'] },
                targets: { type: 'array', items: { type: 'string' } },
                transform: { type: 'object', description: 'Optional {translate: [x,y,z], rotate: [rx,ry,rz]}.' },
                role_filter: { type: 'string' },
                dirty_only: { type: 'boolean' },
                limit: { type: 'integer' },
                dependencies: { type: 'array', items: { type: 'string' } },
                parameters: { type: 'object', description: 'Shared or component-local parameters.' },
                system_parts: { type: 'array', items: { type: 'object' }, description: 'Non-PCB system parts (battery, display, sensor, motor, bracket).' },
                label: { type: 'string', description: 'Checkpoint label.' },
                checkpoint_id: { type: 'string' },
                to_checkpoint: { type: 'string' },
                stage_id: { type: 'string' },
                approve_current: { type: 'boolean' },
                awaiting_user_approval: { type: 'boolean' },
                approval_note: { type: 'string' },
            },
        },
    },
    {
        name: 'mcad_pcb_datums',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Extracts real PCB board outline, thickness, mounting hole coords/diameters/screw metrics, edge connectors, buttons, LEDs & keepout heights from .kicad_pcb (auto-detects active PCB & attaches to project_dir if given).',
        parameters: {
            type: 'object',
            properties: {
                pcb_path: { type: 'string' },
                project_dir: { type: 'string' },
                wall_thickness_mm: { type: 'number' },
                pcb_clearance_mm: { type: 'number' },
            },
        },
    },
    {
        name: 'mcad_plan_enclosure',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Scaffolds a modular component tree (base, cover, mounting_posts, connector_panel, brackets) inside project_dir from PCB datums + system parts, OR compiles a standalone 2-part build123d clamshell script.',
        parameters: {
            type: 'object',
            properties: {
                project_dir: { type: 'string', description: 'Target modular project directory (recommended).' },
                pcb_datums: { type: 'object' },
                pcb_width_mm: { type: 'number' },
                pcb_length_mm: { type: 'number' },
                pcb_thickness_mm: { type: 'number' },
                top_component_height_mm: { type: 'number' },
                bottom_component_height_mm: { type: 'number' },
                standoff_height_mm: { type: 'number' },
                wall_thickness_mm: { type: 'number' },
                corner_radius_mm: { type: 'number' },
                extra_height_mm: { type: 'number' },
                process: { type: 'string', enum: ['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'] },
                mounting: { type: 'string', enum: ['auto', 'brass_heatset_standoffs', 'self_tapping_bosses', 'screwless_slide_rails', 'screwless_snap_cradle'] },
                screw_size: { type: 'string', enum: ['M2', 'M2.5', 'M3'] },
                display: { type: 'object' },
                ports: { type: 'array', items: { type: 'object' } },
                buttons: { type: 'array', items: { type: 'object' } },
                leds: { type: 'array', items: { type: 'object' } },
                system_parts: { type: 'array', items: { type: 'object' } },
                vents: { type: 'boolean' },
                rubber_feet: { type: 'boolean' },
                wall_mount_ears: { type: 'boolean' },
            },
        },
    },
    {
        name: 'mcad_build_and_verify',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Isolated-worker CAD build + live 3D viewport update + mechanical/PCB-fit DRC. Pass project_dir (with optional component_ids/param_overrides) for cached incremental modular builds with auto-checkpoint, OR pass name + script for direct builds.',
        parameters: {
            type: 'object',
            properties: {
                project_dir: { type: 'string' },
                component_ids: { type: 'array', items: { type: 'string' } },
                param_overrides: { type: 'object' },
                auto_checkpoint: { type: 'boolean' },
                force_rebuild: { type: 'boolean' },
                timeout_s: { type: 'integer' },
                name: { type: 'string' },
                script: { type: 'string' },
                output_dir: { type: 'string' },
                process: { type: 'string', enum: ['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'] },
                material: { type: 'string', enum: ['PLA', 'PETG', 'ABS', 'SLA_Resin', 'Nylon_PA12', 'Polycarbonate', 'Aluminum_6061'] },
                pcb_step_path: { type: 'string' },
                pcb_envelope_mm: { type: 'object' },
                expected_holes: { type: 'integer' },
                min_clearance_mm: { type: 'number' },
                export_glb: { type: 'boolean' },
            },
        },
    },
    {
        name: 'mcad_inspect',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Inspects assembly/part structure, B-Rep validity, solid/face/edge counts, bounding box, center of mass, volume, optional cylindrical features (include_features), and optional 2D cross-section SVG (section_plane + section_offset_mm).',
        parameters: {
            type: 'object',
            properties: {
                model_path: { type: 'string' },
                project_dir: { type: 'string' },
                part_name: { type: 'string' },
                include_features: { type: 'boolean' },
                section_plane: { type: 'string', enum: ['XY', 'XZ', 'YZ'] },
                section_offset_mm: { type: 'number' },
            },
        },
    },
    {
        name: 'mcad_measure',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Measures point-to-point distance/delta/angle, model bounding box & volume, OR exact OpenCASCADE pairwise clearance & boolean collision between part1 and part2.',
        parameters: {
            type: 'object',
            properties: {
                point_a: { type: 'array', items: { type: 'number' } },
                point_b: { type: 'array', items: { type: 'number' } },
                point_c: { type: 'array', items: { type: 'number' } },
                model_path: { type: 'string' },
                part1: { type: 'string' },
                part2: { type: 'string' },
                min_clearance_mm: { type: 'number' },
            },
        },
    },
    {
        name: 'mcad_drc_check',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Runs trustworthy mechanical & PCB-fit DRC: B-Rep validity, watertightness, dimensions, wall thickness, FDM overhangs, fastener bores, PCB clearance/collision, mass table & exact fix_recipe actions.',
        parameters: {
            type: 'object',
            properties: {
                model_path: { type: 'string' },
                process: { type: 'string', enum: ['fdm_3d_print', 'sla_resin', 'cnc_aluminum', 'injection_mold'] },
                material: { type: 'string', enum: ['PLA', 'PETG', 'ABS', 'SLA_Resin', 'Nylon_PA12', 'Polycarbonate', 'Aluminum_6061'] },
                pcb_step_path: { type: 'string' },
                pcb_envelope_mm: { type: 'object' },
                expected_holes: { type: 'integer' },
                min_clearance_mm: { type: 'number' },
            },
        },
    },
    {
        name: 'mcad_capture_views',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Auto-opens Product 3D viewport and captures up to 8 labeled PNG views (iso_front, iso_rear, front, back, left, right, top, bottom, xray, translucent, section_xz, section_yz, pcb_split_cutaway, exploded), plus hide_parts (e.g. ["Top_Lid"] for internal audit), focus_part zoom, and custom_angles.',
        parameters: {
            type: 'object',
            properties: {
                views: {
                    type: 'array',
                    items: {
                        type: 'string',
                        enum: ['iso_front', 'iso_rear', 'top', 'bottom', 'front', 'back', 'rear', 'left', 'right', 'xray', 'translucent', 'section_xz', 'section_yz', 'pcb_split_cutaway', 'exploded'],
                    },
                },
                hide_parts: { type: 'array', items: { type: 'string' }, description: 'Hide named parts during capture (e.g. ["Top_Lid"] to inspect PCB standoffs).' },
                focus_part: { type: 'string', description: 'Optional part name to zoom/spotlight onto.' },
                custom_angles: { type: 'array', items: { type: 'object' }, description: 'Optional [{label, azimuth_deg, elevation_deg, mode}].' },
                width_px: { type: 'integer' },
                height_px: { type: 'integer' },
            },
        },
    },
    {
        name: 'mcad_export',
        namespace: 'mcp:arc-mcad',
        category: 'MCAD',
        description: 'Exports CAD assembly to STEP, 3MF, STL, GLB, OBJ, DXF, or SVG AND automatically re-opens the exported file to verify geometry validity and dimensional fidelity.',
        parameters: {
            type: 'object',
            required: ['input_path', 'format'],
            properties: {
                input_path: { type: 'string' },
                format: { type: 'string', enum: ['step', '3mf', 'stl', 'glb', 'dxf', 'svg', 'obj'] },
                output_path: { type: 'string' },
                verify_export: { type: 'boolean' },
            },
        },
    },
];
