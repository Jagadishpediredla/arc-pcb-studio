# Stage 3: Unified Linter, Auto-Repair, KiCad 9 ERC & Visual Sign-Off

- **Stage ID**: `stage_3_verify_erc` (Order 3 of 3)
- **Subsystem**: Schematic
- **Required Tools**: `ecad_lint_and_repair_schematic`, `ecad_run_erc`, `ecad_snip_view`, `ecad_edit_component`, `ecad_nets`, `ecad_get_summary`

---

## 1. Objective
Final quality gate for schematic sign-off in 3 deterministic tool calls: unified AST lint + subcircuit vector check + hierarchy parity + label collision polish + candidate auto-repair (`ecad_lint_and_repair_schematic`), official KiCad 9 CLI Electrical Rules Check (`ecad_run_erc`), and visual inspection (`ecad_snip_view`). ZERO ERC errors are allowed before advancing to PCB design.

---

## 2. Step-by-Step Execution Protocol

1. **Unified Linter, Subcircuit Vectors, Hierarchy Parity, Label Polish & Auto-Repair**:
   - Call `ecad_lint_and_repair_schematic({ sch_path: rootSch, auto_repair: true })`.
   - Automatically runs:
     - 14-rule S-expression linter (`SCH_LINT_001..014`, pin contention, grid snap, overlaps, dangling stubs).
     - Subcircuit vector completeness (`subcircuit_vectors`: reset switches, MCU `NRST`, crystals, LEDs).
     - Multi-sheet hierarchy parity (`hierarchy_parity`: parent sheet pins vs. child hierarchical labels) when `(sheet ...)` blocks exist.
     - Candidate-verified auto-repair (T-junction insertion, duplicate wire pruning, `no_connect` termination) and smart Ref/Value label de-overlapping (`labels_optimized`).

2. **Official KiCad 9 ERC Hard Gate**:
   - Call `ecad_run_erc({ sch_path: rootSch })`.
   - MUST return `passed: true` with `error_count: 0`.
   - If any violation remains, resolve via `ecad_nets`, `ecad_edit_component`, or `ecad_apply_schematic_plan` and re-run `ecad_run_erc` until `0` errors.

3. **Visual Inspection & Sign-Off**:
   - Call `ecad_snip_view({ file: rootSch, mode: "sheet" })` to visually verify the completed layout, readable labels, and clean left-to-right signal flow.

---

## 3. Verification & Exit Gate
- **Linters**: Official `kicad-cli sch erc` (0 errors), `SCH_LINT_001..014` clean, subcircuit vectors 100% complete, hierarchy parity 100%.
- **Exit Criteria**: `ecad_run_erc` reports `passed: true` with `0` errors and visual check confirmed.
- **Advance Command**: Transition to PCB Mode:
  `pico_switch_mode({ target_mode: "pcb", stage: "stage_1_board_sync_dfm" })`
