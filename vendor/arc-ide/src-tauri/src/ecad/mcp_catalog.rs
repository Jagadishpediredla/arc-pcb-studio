//! JSON Schema catalog for the 18 tools exposed by `arc-kicad-mcp`.

use serde_json::{json, Value};

pub fn mcp_tool_catalog() -> Value {
    json!([
        {
            "name": "kicad_get_project_info",
            "description": "Inspect a KiCad project folder or .kicad_pro/.kicad_sch/.kicad_pcb file and return sheets, PCB path, and layers.",
            "inputSchema": {
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Path to KiCad project folder or .kicad_pro/.kicad_sch/.kicad_pcb file." },
                    "level": { "type": "string", "enum": ["summary", "standard", "full"], "description": "Detail tier (default standard omits inactive layer metadata)." }
                }
            }
        },
        {
            "name": "kicad_search_symbols",
            "description": "Search local KiCad .kicad_sym libraries by keyword and optional category.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Keyword (e.g. RP2040, ESP32-S3, BME280, R, C, LED)." },
                    "category": { "type": "string", "description": "Optional category hint (resistor, capacitor, mcu, ic, connector, sensor, power)." },
                    "max_results": { "type": "integer", "description": "Max results (default 15)." },
                    "level": { "type": "string", "enum": ["summary", "standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_get_symbol_info",
            "description": "Inspect full pinout, pin numbers, coordinates, electrical types, and properties for a KiCad lib_id.",
            "inputSchema": {
                "type": "object",
                "required": ["lib_id"],
                "properties": {
                    "lib_id": { "type": "string", "description": "Library:Symbol ID (e.g. Device:R, RF_Module:ESP32-S3-WROOM-1)." },
                    "level": { "type": "string", "enum": ["standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_search_footprints",
            "description": "Search local KiCad .pretty footprint libraries by keyword.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Footprint keyword (e.g. 0603, SOIC-8, QFN-32, USB_C)." },
                    "max_results": { "type": "integer", "description": "Max results (default 15)." },
                    "level": { "type": "string", "enum": ["standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_get_schematic_summary",
            "description": "Inspect a .kicad_sch file returning counts, layout bounds, next block suggestion, structural health audit (floating pins, dangling wires), components, and optional ERC.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string", "description": "Path to .kicad_sch file." },
                    "level": { "type": "string", "enum": ["summary", "pins", "full"], "description": "summary (omits pin arrays), pins (includes pin world coords), or full." },
                    "ref": { "type": "string", "description": "Optional reference filter (e.g. U1) to return full pins for one part only." },
                    "run_erc": { "type": "boolean", "description": "Whether to run official kicad-cli ERC." }
                }
            }
        },
        {
            "name": "kicad_list_components",
            "description": "List placed components in a .kicad_sch file with optional level/ref filtering.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string", "description": "Path to .kicad_sch file." },
                    "level": { "type": "string", "enum": ["summary", "pins", "full"] },
                    "ref": { "type": "string", "description": "Optional reference filter." }
                }
            }
        },
        {
            "name": "kicad_list_nets",
            "description": "Extract electrical netlist via official kicad-cli XML netlist exporter.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string", "description": "Path to root .kicad_sch file." },
                    "net_name": { "type": "string", "description": "Optional net name filter." },
                    "level": { "type": "string", "enum": ["summary", "standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_create_schematic",
            "description": "Create a new KiCad 9.0 .kicad_sch file (auto-creating sibling .kicad_pro project file and optionally .kicad_pcb board).",
            "inputSchema": {
                "type": "object",
                "required": ["file_path"],
                "properties": {
                    "file_path": { "type": "string" },
                    "paper": { "type": "string", "description": "Paper size (A4, A3). Default A4." },
                    "overwrite": { "type": "boolean" },
                    "create_project": { "type": "boolean", "description": "Create matching .kicad_pro project file if missing (default true)." },
                    "create_pcb": { "type": "boolean", "description": "Also initialize matching .kicad_pcb board (default false)." },
                    "board_width_mm": { "type": "number", "description": "Optional board width in mm when create_pcb=true." },
                    "board_height_mm": { "type": "number", "description": "Optional board height in mm when create_pcb=true." }
                }
            }
        },
        {
            "name": "kicad_add_component",
            "description": "Place a KiCad library symbol near the requested coordinate. The harness reserves room for pins and fields, finds a clear 1.27 mm grid position, and returns the actual position.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "lib_id", "ref", "value", "x", "y"],
                "properties": {
                    "file": { "type": "string" },
                    "lib_id": { "type": "string" },
                    "ref": { "type": "string" },
                    "value": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "angle": { "type": "number" },
                    "footprint": { "type": "string" }
                }
            }
        },
        {
            "name": "kicad_edit_component",
            "description": "Update value/footprint/reference, move/rotate, or delete a placed component in a .kicad_sch file.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "ref", "action"],
                "properties": {
                    "file": { "type": "string" },
                    "ref": { "type": "string" },
                    "action": { "type": "string", "enum": ["update", "move_rotate", "delete"] },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "angle": { "type": "number" },
                    "value": { "type": "string" },
                    "footprint": { "type": "string" },
                    "new_ref": { "type": "string" }
                }
            }
        },
        {
            "name": "kicad_connect_pins",
            "description": "Route orthogonal wire segments between two pins. If there is no clear path, returns an error without changing the schematic.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "from_ref", "from_pin", "to_ref", "to_pin"],
                "properties": {
                    "file": { "type": "string" },
                    "from_ref": { "type": "string" },
                    "from_pin": { "type": "string" },
                    "to_ref": { "type": "string" },
                    "to_pin": { "type": "string" },
                    "net_name": { "type": "string" }
                }
            }
        },
        {
            "name": "kicad_connect_pin_to_net",
            "description": "Attach a net label using an outward wire with clearance for the complete wire and label. If there is no clear space, returns an error without changing the schematic.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "ref", "pin", "net_name"],
                "properties": {
                    "file": { "type": "string" },
                    "ref": { "type": "string" },
                    "pin": { "type": "string" },
                    "net_name": { "type": "string" },
                    "label_type": { "type": "string", "enum": ["local", "global", "hierarchical"] }
                }
            }
        },
        {
            "name": "kicad_manage_annotations_and_nc",
            "description": "Add a no_connect marker, standalone net label, custom wire segment, functional-block heading text, or dashed frame box.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "action"],
                "properties": {
                    "file": { "type": "string" },
                    "action": { "type": "string", "enum": ["add_no_connect", "add_label", "add_wire", "add_text", "add_box", "frame_block"] },
                    "refs": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "Member references for frame_block. The tool calculates frame and heading positions from the drawing." },
                    "ref": { "type": "string" },
                    "pin": { "type": "string" },
                    "text": { "type": "string" },
                    "label_type": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "x2": { "type": "number" },
                    "y2": { "type": "number" },
                    "angle": { "type": "number" },
                    "size": { "type": "number", "description": "Optional font height in mm for add_text (default 2.54)." }
                }
            }
        },
        {
            "name": "kicad_run_erc",
            "description": "Execute official kicad-cli sch erc and return JSON violations, error_count, and warning_count.",
            "inputSchema": {
                "type": "object",
                "required": ["sch_path"],
                "properties": {
                    "sch_path": { "type": "string" },
                    "project_root": { "type": "string" },
                    "level": { "type": "string", "enum": ["summary", "standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_run_drc",
            "description": "Execute official kicad-cli pcb drc with optional schematic parity check and return JSON violations.",
            "inputSchema": {
                "type": "object",
                "required": ["pcb_path"],
                "properties": {
                    "pcb_path": { "type": "string" },
                    "project_root": { "type": "string" },
                    "schematic_parity": { "type": "boolean" },
                    "level": { "type": "string", "enum": ["summary", "standard", "full"] }
                }
            }
        },
        {
            "name": "kicad_export_artifacts",
            "description": "Export schematic/PCB manufacturing artifacts via official kicad-cli (sch_svg, sch_pdf, netlist, pcb_svg, pcb_glb, step, bom_csv, pos_csv, gerbers, drill).",
            "inputSchema": {
                "type": "object",
                "required": ["target"],
                "properties": {
                    "target": { "type": "string", "enum": ["sch_svg", "sch_pdf", "netlist", "pcb_svg", "pcb_glb", "step", "bom_csv", "pos_csv", "gerbers", "drill"] },
                    "project_root": { "type": "string" },
                    "sch_path": { "type": "string" },
                    "pcb_path": { "type": "string" },
                    "output_dir": { "type": "string" },
                    "layers": { "type": "array", "items": { "type": "string" } }
                }
            }
        },
        {
            "name": "kicad_pcb_get_board_info",
            "description": "Inspect a .kicad_pcb board using KiCad's official bundled Python pcbnew API (footprints, nets, tracks, outlines, rules).",
            "inputSchema": {
                "type": "object",
                "required": ["pcb_path"],
                "properties": {
                    "pcb_path": { "type": "string" }
                }
            }
        },
        {
            "name": "kicad_pcb_edit",
            "description": "Create, sync from schematic netlist, edit, lint, repair, verify stage gates, or export FastFab bundles on a .kicad_pcb board via KiCad bundled Python pcbnew and ARC native Rust PCB engine.",
            "inputSchema": {
                "type": "object",
                "required": ["pcb_path", "action"],
                "properties": {
                    "pcb_path": { "type": "string" },
                    "action": {
                        "type": "string",
                        "enum": [
                            "batch", "create_board", "sync_from_schematic", "compute_optimal_board_size", "set_board_size", "set_copper_layers", "set_layer_constraints",
                            "place_footprint", "move_rotate_footprint", "nudge_footprint", "align_footprints", "flip_footprint", "update_footprint", "remove_footprint", "list_footprints", "auto_place_board", "apply_placement_plan",
                            "route_trace", "route_net", "route_diff_pair", "autoroute", "chamfer_traces", "gloss_routes", "add_teardrops", "add_via",
                            "add_zone", "add_keepout_zone", "fill_zones", "pour_empty_space_gnd_flood",
                            "query_traces", "delete_traces", "get_ratsnest", "check_clearance",
                            "place_silkscreen_refs", "add_board_silkscreen", "add_board_text", "edit_board_text", "delete_board_text", "inspect_layer_items", "auto_silkscreen_and_3d_audit",
                            "set_design_rules", "check_courtyards", "update_net", "add_pad_net",
                            "lint_board", "evaluate_stage_gate", "auto_repair_board",
                            "render_layer_snapshots", "export_fastfab_bundle", "audit_evidence", "inspect_pcb_ast_context",
                            "edit_pcb_sexpr", "semantic_verify_board", "summarize_net_copper", "summarize_vias", "summarize_board_sections", "inspect_spatial_map", "shrink_board_outline", "run_pcb_script", "get_stackup", "backannotate_footprints", "get_pcb_engines", "decompile_pcb_json", "sync_pcb_json", "lamina_check", "lamina_review"
                        ]
                    },
                    "params": { "type": "object", "description": "Action-specific arguments (sch_path, layers, x_mm, y_mm, width_mm, height_mm, footprint_id, ref, value, layer, side_mode, edge_margin_mm, courtyard_gap_mm, constraints, title, revision, labels, x1_mm, y1_mm, x2_mm, y2_mm, net_name, clearance_mm, edge_inset_mm)." }
                }
            }
        }
,
        {
            "name": "kicad_nets",
            "description": "Unified, filterable S-expression net read/write/verify tool across single/multi-sheet schematics and PCBs. Supports overview, component (depth=direct|full), between (pin-to-pin + intermediate + shunt components), node/junction-to-junction, connect, rename_net, disconnect, attach_power, verify_schematic, and verify_parity (Schematic<->PCB).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["overview", "component", "between", "node", "connect", "rename_net", "disconnect", "attach_power", "verify_schematic", "verify_parity"] },
                    "sch_path": { "type": "string" },
                    "pcb_path": { "type": "string" },
                    "file": { "type": "string" },
                    "domain": { "type": "string", "enum": ["schematic", "pcb"] },
                    "ref": { "type": "string" },
                    "pin": { "type": "string" },
                    "depth": { "type": "string", "enum": ["direct", "full"] },
                    "from_ref": { "type": "string" },
                    "to_ref": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "target": { "type": "string" },
                    "net_name": { "type": "string" },
                    "old_name": { "type": "string" },
                    "new_name": { "type": "string" },
                    "rail": { "type": "string" },
                    "label_type": { "type": "string", "enum": ["global", "local", "hierarchical"] },
                    "mark_no_connect": { "type": "boolean" },
                    "point_mm": { "type": "array", "items": { "type": "number" } },
                    "to_point_mm": { "type": "array", "items": { "type": "number" } },
                    "tolerance_mm": { "type": "number" },
                    "net_filter": { "type": "string" },
                    "ref_filter": { "type": "string" },
                    "kind": { "type": "string", "enum": ["all", "power", "ground", "signal", "unconnected"] },
                    "power_only": { "type": "boolean" },
                    "signal_only": { "type": "boolean" },
                    "single_pin_only": { "type": "boolean" },
                    "unrouted_only": { "type": "boolean" },
                    "include_geometry": { "type": "boolean" },
                    "max_hops": { "type": "number" },
                    "limit": { "type": "number" }
                }
            }
        },
        {
            "name": "kicad_plan_schematic_sheet",
            "description": "Allocate aligned top-left Row 1..3 functional block boxes on the 2.54 mm KiCad grid with red dashed borders, bold headings, and Title-Block Keep-Out directly into a .kicad_sch file.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "blocks"],
                "properties": {
                    "file": { "type": "string" },
                    "paper": { "type": "string", "enum": ["A3", "A4", "A2"] },
                    "title": { "type": "string" },
                    "blocks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["id", "title"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "row": { "type": "integer", "enum": [1, 2, 3] },
                                "weight": { "type": "number" }
                            }
                        }
                    }
                }
            }
        },
        {
            "name": "kicad_build_schematic_block",
            "description": "Declaratively place and wire one functional block on the 2.54 mm KiCad alignment grid with shared top/right/bottom edge datums, polarity-verified orientation (VCC UP, GND DOWN, diodes A->K, connectors facing inward), shared rail buses, differential staggered same-side net labels, and Ref/Value collision cleanup.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "components"],
                "properties": {
                    "file": { "type": "string" },
                    "block_id": { "type": "string" },
                    "title": { "type": "string" },
                    "bounds": { "type": "array", "items": { "type": "number" } },
                    "components": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["ref", "lib_id", "value", "pins"],
                            "properties": {
                                "ref": { "type": "string" },
                                "lib_id": { "type": "string" },
                                "value": { "type": "string" },
                                "footprint": { "type": "string" },
                                "role": { "type": "string", "enum": ["input", "input_series", "main_ic", "series", "pullup", "shunt", "decoupling", "output", "testpoint"] },
                                "angle": { "type": "number" },
                                "at_mm": { "type": "array", "items": { "type": "number" } },
                                "grid_col": { "type": "integer" },
                                "grid_row": { "type": "integer" },
                                "pins": { "type": "object" }
                            }
                        }
                    },
                    "power_flag_nets": { "type": "array", "items": { "type": "string" } },
                    "hierarchical_nets": { "type": "array", "items": { "type": "string" } },
                    "notes": { "type": "array", "items": { "type": "string" } }
                }
            }
        },
        {
            "name": "kicad_apply_schematic_plan",
            "description": "Build all planned functional blocks atomically on the 2.54 mm KiCad alignment grid with shared top/right/bottom edge datums, direct A* wiring for intra-block 2-pin nets, shared supply/GND rail buses, differential staggered labels, uniform row-height frame packing, and connectivity check verification.",
            "inputSchema": {
                "type": "object",
                "required": ["file", "blocks"],
                "properties": {
                    "file": { "type": "string" },
                    "compact_frames": { "type": "boolean" },
                    "blocks": { "type": "array", "items": { "type": "object" } },
                    "checks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["from", "to"],
                            "properties": {
                                "from": { "type": "string" },
                                "to": { "type": "string" },
                                "different_nets": { "type": "boolean" }
                            }
                        }
                    }
                }
            }
        },
        {
            "name": "kicad_optimize_schematic_labels",
            "description": "Resolve Ref/Value/Power-flag label collisions across a .kicad_sch file so zero labels touch symbol bodies, wires, junctions, or red section borders.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string" }
                }
            }
        },
        {
            "name": "kicad_plan_hierarchical_sheets",
            "description": "Create and align a multi-sheet KiCad 9 hierarchical schematic root (blue sheet boxes, sheet pins, child .kicad_sch files with matching hierarchical_labels, and sheet_instances page paths).",
            "inputSchema": {
                "type": "object",
                "required": ["file", "sheets"],
                "properties": {
                    "file": { "type": "string" },
                    "paper": { "type": "string" },
                    "title": { "type": "string" },
                    "sheets": { "type": "array", "items": { "type": "object" } }
                }
            }
        },
        {
            "name": "kicad_inspect_snip_target",
            "description": "Resolve exact [minX, minY, maxX, maxY] mm bounds for a schematic functional block name, hierarchical sheet, or component surroundings for low-token visual snipping.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string" },
                    "block": { "type": "string" },
                    "component_ref": { "type": "string" },
                    "surroundings_mm": { "type": "number" }
                }
            }
        },
        {
            "name": "kicad_audit_hierarchical_sheets",
            "description": "Audit multi-sheet KiCad 9 root schematic for child file existence and 100% parent sheet pin <-> child hierarchical_label parity.",
            "inputSchema": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string" }
                }
            }
        }
    ])
}
