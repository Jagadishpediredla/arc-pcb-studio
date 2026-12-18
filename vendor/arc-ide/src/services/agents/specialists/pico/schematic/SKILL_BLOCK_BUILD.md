---
name: pico-schematic-block-builder
description: Skill 2/3 — Stage 2: Bidirectional kicad.json (arc-kicad-v2) Authoring, Instant Rust Linter Hook, Component Properties & Multi-Sheet Layout.
---

# Skill 2: `kicad.json` Synthesis, Low-Level Component Properties & Multi-Sheet Layout (Stage 2)

## 1. Authoring & Iterating via `others/circuit/kicad.json` (`write_file` / `edit_file`)
Use the manifest path from the active workspace snapshot. Author the complete `arc-kicad-v2` document via a single `write_file` call with `overwrite: true`. Write real components in every block, each with `ref`, `lib`, and complete pin-to-net mapping in `pins`.

### Layout Modes: Pure Declarative vs. Optional Spatial Control
1. **Fresh Circuits (Pure Declarative)**: Do NOT provide manual coordinates. The native Rust compiler computes the optimal 50-mil ($1.27\,\text{mm}$) grid layout, crystal oscillator triplets, RC reset ladders, collision-free rail buses, and pin stub labels automatically.
2. **User Nudge & Decluttering (Optional Spatial Parameters)**: When the user asks to move, declutter, or rotate a component, wire, or label, specify optional spatial parameters in `kicad.json` or use `ecad_manage_component` / `ecad_manage_layout`:
   - `dx_grid`, `dy_grid`: Relative horizontal/vertical shift in standard 50-mil ($1.27\,\text{mm}$) grid steps (e.g. `"dx_grid": 2` shifts 2 grids right).
   - `dx_mm`, `dy_mm`: Relative horizontal/vertical shift in mm.
   - `at_mm: [x, y]`: Explicit absolute coordinates (snapped to 1.27mm grid).
   - `grid_col`, `grid_row`: Explicit 0-based column/row cell within the block frame.
   - `angle`: Symbol rotation ($0^\circ, 90^\circ, 180^\circ, 270^\circ$).
   - `mirror`: Axis flip (`"x"`, `"y"`, or `"none"`).

Specify block `row` (1..3) and optional `weight` (e.g. 1.25) to balance sheet layout. An empty plan cannot be compiled. The write automatically runs the native compiler. Proceed to verification after a successful compile in the same task.

### Instant Rust Pre-Compile Linter Hook (Automatic on `kicad.json` Only)
Every `write_file` / `edit_file` targeting `kicad.json` immediately invokes the native Rust linter & compiler and appends the result directly into the tool response:
- **`LINT_KJ_001` / `002`**: JSON syntax & `arc-kicad-v2` schema structure (`blocks` or `sheets` required).
- **`LINT_KJ_003`**: Verifies every `lib` against real disk `.kicad_sym` libraries and returns exact `suggestions` on any typo.
- **`LINT_KJ_004`**: Verifies every key in `pins` exists on that symbol and returns `valid_pins` on mismatch.
- **`LINT_KJ_005`**: Enforces globally unique `ref` designators and KiCad `id` UUIDs.
- **`LINT_KJ_006`**: Checks multi-sheet hierarchical `ports` and `inter_sheet` link parity.
- **`LINT_KJ_007`**: Flags `power_flags` placed on nets already driven by a `power_out` pin (LDO/Buck output).
- **`LINT_KJ_008`**: Verifies explicit `fp` footprints against disk `.pretty` libraries (returns suggestions if invalid; omits error when left blank so symbol default auto-resolves).
- **Atomic Compile & Backfill**: On 0 lint errors, compiles single-sheet or multi-sheet `.kicad_sch` files atomically with Row 1–3 frames, 2.54mm placement, A* orthogonal routing, rail buses, label collision polish, and backfills KiCad UUIDs (`id`) and resolved footprints (`fp`) into `kicad.json`.

## 2. Multi-Sheet Hierarchical Projects (`sheets: [...]`)
When a design exceeds ~8 blocks or needs clean subsystem sheets (e.g. `power.kicad_sch`, `mcu.kicad_sch`, `comms.kicad_sch`):
```json
{
  "$schema": "arc-kicad-v2",
  "project": "IndustrialPLC",
  "paper": "A3",
  "sheets": [
    {
      "id": "power",
      "title": "Power Regulation",
      "file": "power.kicad_sch",
      "ports": [{ "name": "+24V", "dir": "input" }, { "name": "+3V3", "dir": "output" }, { "name": "GND", "dir": "passive" }],
      "blocks": [ { "id": "psu", "title": "BLOCK 1: 24V TO 3.3V", "row": 1, "components": [...] } ]
    },
    {
      "id": "mcu",
      "title": "MCU Core",
      "file": "mcu.kicad_sch",
      "ports": [{ "name": "+3V3", "dir": "input" }, { "name": "GND", "dir": "passive" }],
      "blocks": [ { "id": "core", "title": "BLOCK 2: STM32 CORE", "row": 2, "components": [...] } ]
    }
  ],
  "inter_sheet": [
    { "from": "power.+3V3", "to": "mcu.+3V3", "net": "+3V3" }
  ]
}
```
Or create, edit, rename, and delete internal sheets & blocks on the fly with `ecad_manage_layout({ action: "add_sheet" | "edit_sheet" | "rename_sheet" | "delete_sheet" | "add_block" | "edit_block" | "rename_block" | "delete_block" | "move_block" | "batch" })`.

## 3. Spatial Component Inspection & Manipulation (`ecad_manage_component`)
Use `ecad_manage_component` to inspect exact grid coordinates and surgically nudge or rotate components:
- **Inspect spatial pose & pin connectivity**: `ecad_manage_component({ action: "fetch", target: "U1" })`.
  Returns `at_mm`, `grid_50mil: [col, row]`, `grid_100mil: [col, row]`, `angle`, `mirror`, and all pins with world & grid coordinates.
- **Nudge by grid or mm**: `ecad_manage_component({ action: "write", target: "R1", patch: { dx_grid: 2, dy_grid: 0 } })` (shifts 2 grid units right; attached wires and labels travel with the component).
- **Rotate symbol**: `ecad_manage_component({ action: "write", target: "C1", patch: { rotate_deg: 90 } })` or explicit `angle: 180`.
- **Edit values or footprints**: `ecad_manage_component({ action: "write", target: "U1", patch: { value: "ESP32-S3", footprint: "..." } })`.
- **Delete component**: `ecad_manage_component({ action: "delete", target: "R9" })`.
- Mutates `.kicad_sch` S-expression directly and reverse-syncs `kicad.json` automatically with 0ms latency.

## 4. Bulk Spatial Layout, Wire & Label Management (`ecad_manage_layout` + `ecad_nets`)
- **Spatial telemetry**: `ecad_manage_layout({ action: "inspect_layout" })` — returns all blocks, components with grid coordinates, wire counts, and labels for full spatial awareness.
- **Project sheet structure**: `ecad_manage_layout({ action: "list_structure" })`.
- **Move components or an entire block**: `ecad_manage_layout({ action: "move_group", refs: ["R1", "C1"], dx_grid: 2, dy_grid: 0 })` or `block_id: "power"` — shifts components plus enclosed wires, labels, junctions, and no-connects on the 1.27mm grid.
- **Move a cluttered net label**: `ecad_manage_layout({ action: "move_label", label_text: "NRST", dx_grid: 0, dy_grid: -2 })` or `angle: 90`.
- **Move/nudge a wire segment**: `ecad_manage_layout({ action: "move_wire", at_mm: [120.65, 85.09], dx_grid: 1, dy_grid: 0 })`.
- **Label de-overlap across all sheets**: `ecad_manage_layout({ action: "tidy_labels" })`.
- **Surgical net queries & traces**: `ecad_nets({ action: "overview" | "component" | "between" | "connect" | "rename_net" | "attach_power" })`.
- **Stage 2 Exit Gate**: `kicad.json` linted and compiled cleanly to `.kicad_sch`. Advance to Stage 3 (`stage_3_verify_erc`).
