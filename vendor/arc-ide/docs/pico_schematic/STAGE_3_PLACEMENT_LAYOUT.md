# Stage 2: Block-Wise & Sheet-Wise Declarative Schematic Synthesis

- **Stage ID**: `stage_2_compile_schematic` (Order 2 of 3)
- **Subsystem**: Schematic
- **Required Tools**: `ecad_apply_schematic_plan`, `ecad_edit_component`, `ecad_nets`, `ecad_get_summary`

---

## 1. Objective
Compile the schematic progressively or holistically via `ecad_apply_schematic_plan`: build subsystem blocks (`blocks`) or multi-sheet hierarchical sheets (`sheets`) without being constrained to a single rigid one-shot dump. The Rust compiler automatically creates missing `.kicad_sch`/`.kicad_pro` files, partitions Row 1–3 red dashed frames (or blue hierarchical sheets + child `.kicad_sch` files), infers `PWR_FLAG` drivers, populates default footprints, snaps components to the `2.54 mm` grid, routes orthogonal Manhattan A* wires and shared rail buses, optimizes label positions, validates `checks`, and opens Circuit.

---

## 2. Step-by-Step Execution Protocol

1. **Block-Wise & Sheet-Wise Declarative Compilation via `ecad_apply_schematic_plan`**:
   - Synthesize schematic blocks progressively (e.g. Power block, MCU block, Sensor/Interface blocks) or modular hierarchical `sheets` using `ecad_apply_schematic_plan({ file, paper: "A3", title, blocks, sheets, checks })`.
   - Assign optional `row: 1` (Power/Inputs), `row: 2` (MCU/Core/AFE), `row: 3` (Comms/Outputs, automatically clearing Title-Block Keep-Out $x < 279.4\text{ mm}$).
   - Assign semantic component `role`s (`input`, `input_series`, `main_ic`, `series`, `pullup`, `shunt`, `pulldown`, `output`, `testpoint`) and verified `pins` maps (`{ "1": "GND", "2": "+3V3" }`).

2. **Automatic System Guarantees**:
   - **Auto `PWR_FLAG`**: Automatically attaches `power:PWR_FLAG` to any externally fed `power_in`-only rail (`+5V`, `+3V3`, `GND`) lacking a `power_out` driver.
   - **Auto Footprints**: Uses symbol library default footprints automatically when `footprint` is omitted.
   - **Direct A* Wiring & Rail Merging**: Routes strictly intra-block 2-pin nets directly with orthogonal Manhattan A*; merges shared supply/GND rail buses; staggers dense same-side chevron labels; runs sheet-wide label collision polish.

3. **Surgical Edits (Only if Needed)**:
   - Use `ecad_edit_component` or `ecad_nets` for targeted value/footprint/net updates on existing sheets.

---

## 3. Verification & Exit Gate
- **Linters**: `SCH_LINT_003` (Grid alignment), `SCH_LINT_004` (Zero overlapping bodies), `SCH_LINT_005` (Orthogonal Manhattan wires), `SCH_LINT_009` (`PWR_FLAG` coverage).
- **Exit Criteria**: All functional blocks compiled cleanly via `ecad_apply_schematic_plan` with `checks` assertions passing 100%.
- **Advance Command**: `pico_switch_mode({ target_mode: "schematic", stage: "stage_3_verify_erc" })`
