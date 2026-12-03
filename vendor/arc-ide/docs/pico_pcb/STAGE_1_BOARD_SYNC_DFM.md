# PCB Stage 1: Board Setup, DFM & In-Bounds Netlist Sync

- **Stage ID**: `stage_1_board_sync_dfm` (Order 1)
- **Subsystem**: PCB
- **Required Tools**: `ecad_search_footprints`, `ecad_edit_pcb`, `ecad_get_summary`, `ecad_nets`
- **Allowed Actions**: `create_board`, `set_board_size`, `set_copper_layers`, `set_design_rules`, `sync_from_schematic`, `compute_optimal_board_size`, `inspect_pcb_ast_context`, `lint_board`

---

## 1. Objective
Establish the board outline, configure manufacturer DFM clearance rules and copper stackup, verify every schematic footprint, and sync all components strictly inside the board boundary with zero out-of-board parts.

---

## 2. Step-by-Step Execution Protocol

1. **Verify Footprints**:
   - Confirm every schematic part has a real, library-qualified footprint (call `ecad_search_footprints` if any package needs validation).

2. **Compute Optimal Board Size & Closed Outline**:
   - Sizing heuristic: `Edge.Cuts` area must be $\ge 1.8\times$ total component courtyard area for 2-layer, or $\ge 1.5\times$ for 4-layer boards (target 52% top-only / 68% double-sided packing density).
   - Call `ecad_edit_pcb({ pcb_path, action: "create_board", params: { width_mm, height_mm, corner_radius_mm: 2.0 } })` or `set_board_size`.
   - **Optional Mounting Holes**: Corner mounting holes are NOT auto-added. Only pass `mounting_holes: true` (and optional `mounting_hole_footprint` / `mounting_hole_inset_mm`) or place `MountingHole` footprints deliberately when mechanical enclosure mounting is required.

3. **Select Layer Stackup & DFM Profile**:
   - Layer rules: 2L for $\le 150$ pins; 4L for $> 150$ pins, USB High-Speed, or RF modules; 6L for fine-pitch BGA.
   - Call `ecad_edit_pcb({ pcb_path, action: "set_copper_layers", params: { count: 2 | 4 | 6 } })`.
   - Call `ecad_edit_pcb({ pcb_path, action: "set_design_rules", params: { profile: "jlcpcb_2layer" | "jlcpcb_4layer" } })` to set track/space floors ($\ge 0.127\text{ mm}$) and minimum annular rings ($\ge 0.125\text{ mm}$).

4. **In-Bounds Netlist Synchronization**:
   - Call `ecad_edit_pcb({ pcb_path, action: "sync_from_schematic", params: { sch_path } })`.
   - The native engine packs all footprints strictly inside `Edge.Cuts`.
   - MUST report `out_of_board_count == 0` and `missing_footprints == 0`.

---

## 3. Verification & Exit Gate
- **Linters**: `LINT_001` (Closed Edge.Cuts), `LINT_002` (Copper layer count), `LINT_003` (In-bounds check), `LINT_014` (Netlist parity).
- **Exit Criteria**: Closed `Edge.Cuts` outline configured, DFM loaded, and `sync_from_schematic` reports `0` out-of-board footprints.
- **Advance Command**: `pico_switch_mode({ target_mode: "pcb", stage: "stage_2_floorplan_placement" })`
