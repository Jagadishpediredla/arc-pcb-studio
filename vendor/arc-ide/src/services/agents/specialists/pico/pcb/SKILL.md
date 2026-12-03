# PICO PCB Sub-Skill 1: Board Setup, Footprints & Corpus-Calibrated Placement (Stages 1–2)

> Calibrated on 47 real open-source production KiCad boards (35-board ARC corpus + 12 GitHub ESP32/RP2040/STM32 boards).
> Core goal: **Zero out-of-board components**, crisp symmetrical grid alignment, real-world functional zoning, and zero courtyard collisions BEFORE pouring planes or routing.

---

## Stage 1: Board Setup, Footprint Verification & Strictly In-Bounds Sync (`stage_1_board_sync_dfm`)

1. **Verify Footprint Assignments First**:
   - Confirm every schematic component has a valid `Library:Footprint` string (use `ecad_search_footprints` for any missing or mismatched package).
   - Never leave generic placeholders or missing footprints before syncing.
2. **Choose Board Outline & Copper Layer Count**:
   - Size `Edge.Cuts` with `>= 1.8x` total component courtyard area (2-layer) or `>= 1.5x` (4-layer) so parts fit comfortably with routing channels and mounting margins.
   - Layer selection:
     - **2-Layer (`F.Cu` + `B.Cu`)**: Low/medium complexity (`<= 150` pins, no USB-HS/BGA).
     - **4-Layer (`F.Cu` / `In1.Cu GND` / `In2.Cu PWR` / `B.Cu`)**: High pin-count MCUs (`> 150` pins), RF/WiFi/BLE boards, USB-HS, or dense mixed-signal designs.
     - **6-Layer**: Fine-pitch BGA (`<= 0.8mm`) or differential high-speed buses.
3. **Configure DFM Rules, Optional Mounting Holes & Sync Netlist**:
   - Call `ecad_edit_pcb` with `create_board` / `set_board_size`, `set_copper_layers`, `set_design_rules` (`dfm_profile: "jlcpcb_2layer"` or `"jlcpcb_4layer"`), then `sync_from_schematic`.
   - **Mechanical Mounting Holes Are AI/User-Managed (Not Auto-Added)**: Do NOT add corner mounting holes on breadboard headers, compact modules, or boards that don't need them. Only pass `mounting_holes: true` (with `mounting_hole_footprint` & `mounting_hole_inset_mm`) or place `MountingHole` footprints deliberately when the user or enclosure mechanically requires screw standoffs.
   - The native sync engine reads actual `Edge.Cuts` bounds and packs every footprint strictly inside the board perimeter (`out_of_board_count == 0`).
   - **Exit Gate**: Closed `Edge.Cuts`, DFM rules set, `sync_from_schematic` succeeded with `0` missing footprints and `0` out-of-board parts.

---

## Stage 2: Semantic Floorplanning & Corpus-Calibrated Auto-Placement (`stage_2_floorplan_placement`)

1. **Run Native Rust Auto-Placement FIRST (Never Randomly Scatter Parts)**:
   ```json
   {
     "pcb_path": "<path.kicad_pcb>",
     "action": "auto_place_board",
     "params": {
       "side_mode": "auto",
       "edge_margin_mm": 1.5,
       "courtyard_gap_mm": 0.35,
       "grid_step_mm": 0.5,
       "constraints": [
         { "ref": "J1", "edge": "left" },
         { "ref": "U1", "edge": "top" }
       ]
     }
   }
   ```
   - `side_mode` choices:
     - `"top_only"`: Single-sided assembly (lowest PCBA cost; default when user asks for single-sided or when board area easily fits all parts on `F.Cu`).
     - `"double_sided"`: Places low-profile SMD passives (`R`/`C <= 4mm`) on `B.Cu` under top ICs when board size is tight or user requests compact double-sided layout.
     - `"auto"`: Automatically selects `top_only` when component area `<= 55%` of board area, and activates `double_sided` B.Cu passives when `> 55%` (matching the 47-board production corpus where 84.5% of B.Cu parts are low-profile passives).

2. **Real-World Functional Placement Rules (Enforced by Rust Engine + Agent Review)**:
   - **RF / Wireless Modules (ESP32, WROOM, nRF52, LoRa, Antennas)**: Place at the **top or outer board edge** (`~1.85mm` inset) with the PCB antenna section oriented outward and **zero copper pour or traces** underneath the antenna keepout.
   - **Connectors & Interfaces (USB-C, Power Barrel/Terminal, Pin Headers, Qwiic/STEMMA)**: Place cleanly along **board perimeter edges or corners** (`1.4–4.8mm` inset), facing outward with unobstructed mating clearance.
   - **Core MCU / SoC (non-RF)**: Place near the **board center** with cardinal rotation (`0°/90°/180°/270°`) for balanced omnidirectional routing fanout.
   - **Decoupling Capacitors & Crystals**: Pin Tier-1 `100nF` bypass caps **`<= 2.5mm`** directly beside their IC `VDD`/`GND` pins; place crystals **`<= 4.0mm`** from MCU `XTAL` pins with symmetric load caps.
   - **Indicator LEDs & User Buttons**: Align in **crisp symmetrical rows or columns** inside the readable board edge (never floating outside `Edge.Cuts`, never rotated at jagged angles).
   - **Ripple-Layer Hierarchy & Equal-Pitch Size Grouping**: Anchor biggest chips/connectors first (Wave 0: MCU center, USB/RF corners/edges -> Wave 1: LDOs/drivers/blocks -> Wave 2+: pin-ordered passives). Same-length SMD/SOD parts (`C`/`R`/`D`/`FB`) align on shared grid datums with matching aspect orientation, strictly equal pitch (`equal_spacing_banks`), and rigid-bank compaction to eliminate dead space (`courtyard_gap_mm: 0.45`, configurable down to `0.30`). Explicit `constraints` (`rotation_deg`, `edge`, `side`, `x_mm`/`y_mm`) are strictly locked across all optimization passes.
   - **Cardinal Rotations & Symmetrical Grid**: 96–100% of components on production boards use strict `0°/90°/180°/270°` rotations snapped to a `0.5mm` placement grid with `>= 0.35mm` courtyard clearance.

3. **Surgical Adjustments & Mandatory 2D Visual Verification**:
   - Inspect the layout visually using `ecad_snip_view({ mode: "board", view: "pcb_2d", side: "top" })` (and `side: "bottom"` if double-sided).
   - Run `ecad_edit_pcb({ pcb_path, action: "check_courtyards" })` — MUST report `0` collisions and `out_of_board_count == 0`.
   - If the user requests rearranging specific components or resizing the PCB, pass updated `constraints` to `auto_place_board` or apply targeted `move_rotate_footprint` + re-check courtyards.
   - **Exit Gate**: `out_of_board_count == 0`, `check_courtyards == 0` overlaps, crisp alignment verified in 2D snip -> advance to `stage_3_power_return_planes`.

## Declarative & Auto-Partitioned Block Sections (`summarize_board_sections` & `auto_place_board`)
- On large or multi-domain boards, NEVER dump or edit the whole board as one flat bag of footprints:
  1. Call `ecad_edit_pcb({ pcb_path, action: "summarize_board_sections" })` for a compact Section Map (`SEC_POWER`, `SEC_MCU_CORE`, `SEC_RF_WIRELESS`, `SEC_TIMING_XTAL`, `SEC_SENSOR_*`, `SEC_IO_PERIMETER`, bounds, density, internal nets, and cut/interface nets).
  2. Call `ecad_edit_pcb({ pcb_path, action: "summarize_board_sections", params: { section_id: "SEC_POWER" } })` to slice ONLY one functional block's footprints and airwires at a time so complex boards stay clutter-free.
- Pass optional `keepouts` (`[{ x_min_mm, y_min_mm, x_max_mm, y_max_mm, layers, reason }]`), `proximity_claims` (`[{ ref_a, ref_b, max_dist_mm }]`), and `blocks` (`[{ name, refs, region_x_mm, region_y_mm, width_mm, height_mm }]`) to steer the multi-seed SA + OBB SAT legalizer (when `blocks` is omitted, Rust auto-synthesizes functional macro-block zones from netlist signal flow).
- If `auto_place_board` returns `ok: false` (`unplaced_refs.length > 0` or `collision_count > 0`), NEVER ignore it: expand board size to >= `recommended_min_board_area_mm2` or set `side_mode: "double_sided"` and re-run.

## Hybrid Python S-Expression AST & Compact Placement Rules
- Call `ecad_edit_pcb({ pcb_path, action: "inspect_pcb_ast_context" })` for 95–97% token-compressed millimeter JSON + pad/net coordinates (via pure-Python `kicad_pcb_ast.py` — zero desktop KiCad dependency).
- **Stage 1 Compact Sizing**: Always run `compute_optimal_board_size` before `set_board_size` (targets 52% top-only / 68% double-sided density; enforces strict Top-Only vs Double-Sided policy and THT cross-side exclusion).
- **Stage 2 Production Placement**: Enforce Signal-Flow DAG (`Power In -> Regulator -> Core MCU -> Drivers/Crystals -> Output Connectors`), Star-Junction Hubs, flush perimeter connectors, centered Core MCU, and **IC-relative horizontal/vertical passive rows & columns sorted in pin order** with **0 collisions** (`F.Cu`, `B.Cu`, and THT cross-side).

## Atomic Layout, Python Scripting SDK & 2D/3D Spatial Tools (`run_pcb_script`, `inspect_spatial_map`, `shrink_board_outline`)
- **Python PCB Scripting (`action: "run_pcb_script"`)**: Write clean Python with pre-bound `pcb` (`PcbScriptApi` over KiCad 5–10 S-expr AST) inside an isolated temp copy validated by Rust OBB SAT + semantic linting before commit:
  - Spatial math & queries: `pcb.board_bounds()`, `pcb.bbox(ref)`, `pcb.edge_gap(a, b)`, `pcb.neighbors(ref, radius_mm)`, `pcb.pad_pos(ref, pad)`, `pcb.ascii_map(layer, step_mm)`.
  - Relative placement & alignment: `pcb.set_pos(ref, x, y, rot)`, `pcb.move_by(ref, dx, dy, d_rot)`, `pcb.place_relative(ref, anchor, side, gap_mm, align)`, `pcb.align(refs, mode, spacing_mm)`, `pcb.flip_side(ref)`, `pcb.shrink_outline(margin_mm)`.
  - Copper width & length math: `pcb.segments(net, layer)`, `pcb.net_length(net)`, `pcb.set_net_width(net, width_mm)`, `pcb.add_trace(net, points, width_mm, layer)`, `pcb.length_match_meander(net, target_length_mm)`, `pcb.set_silk(ref, x, y, rot)`.
- **2D Top/Bottom Spatial Map & Compact Shrinking**: Call `inspect_spatial_map` to inspect ASCII top (`F.Cu`) & bottom (`B.Cu`) occupancy grids, free rectangular pockets (`free_pockets_top/bottom`), tightest neighbor gaps, and 3D stackup heights; call `shrink_board_outline` to contract dead perimeter space cleanly around courtyards.
- **Precision Atomic Tweaks**: Use `nudge_footprint` (`dx_mm`, `dy_mm`, `d_rotation_deg`), `align_footprints` (`refs`, `mode`: `"horizontal"|"vertical"|"distribute_x"|"distribute_y"|"stack"`), and `flip_footprint` (`ref`, `target_side`) to refine alignment or bottom-side placement without disturbing unrelated parts.
- **S-Expression AST Read/Edit**: Use `inspect_pcb_ast_context` for millimeter JSON + pad/net coordinates and `edit_pcb_sexpr` (`op`: `"read_summary"|"add_text"|"edit_text"|"delete_text"|"nudge_footprint"|"rotate_footprint"|"align_footprints"|"set_net_class_width"|"delete_traces"`) when deterministic AST inspection or direct S-expression updates are needed.
- **Live Follow-Agent Views**: Unless `silent: true`, mutations keep the ECAD 2D/3D viewers live in sync (`ecad_snip_view` transitions smoothly between `pcb_2d` and `pcb_3d` unless the user takes manual tab control).
