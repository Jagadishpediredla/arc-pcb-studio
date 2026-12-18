---
name: pico-schematic-end-verification
description: Skill 3/3 — Stage 3: Unified Linter + Auto-Repair, Official KiCad 9 ERC Hard Gate & Visual Snip Sign-Off.
---

# Skill 3: One-Shot Lint+Repair+ERC Hard Gate & Batched Visual Sign-Off (Stage 3)

## Stage 3 (`stage_3_verify_erc`) — Fast 2-Call Verification & Sign-Off Sequence

Run this exact 2-call verification sequence on EVERY schematic before declaring completion or transitioning to PCB:

### 1. One-Shot Unified Lint, Auto-Repair & Official KiCad 9 ERC (`ecad_run_erc`)
- Call `ecad_run_erc({ sch_path: rootSch, auto_repair: true })`.
- In **ONE single call**, the backend automatically runs:
  1. **14-Rule S-Expression Linter (`SCH_LINT_001..014`)**: `lib_symbols`, footprints, grid snap, zero overlapping bodies, orthogonal wires, zero dangling stubs, `PWR_FLAG` coverage, pin drive contention.
  2. **Subcircuit Vector Completeness & Multi-Sheet Hierarchy Parity**: Reset/crystal/LED electrical path checks + parent `(sheet ...)` vs child `(hierarchical_label ...)` port parity.
  3. **Auto-Repair & Label Polish**: Missing T-junctions, duplicate wire pruning, unused IC `no_connect` flags, and Ref/Value/label de-overlap.
  4. **Official `kicad-cli sch erc`**: **Hard Requirement** — MUST return `passed: true` and `error_count: 0`.
- *(You can also call `ecad_lint_and_repair_schematic` standalone if you only want structural repair without running `kicad-cli` yet.)*
- If any ERC error remains, fix via `edit_file` on `others/circuit/kicad.json` (auto-lints & recompiles), `ecad_manage_component({ action: "batch_write" })`, `ecad_manage_layout({ action: "batch" })`, or `ecad_nets({ action: "batch" })`, then re-run `ecad_run_erc({ sch_path: rootSch })` until `0` errors.

### 2. Batched Multi-View Visual Sign-Off (`ecad_snip_view`)
- Capture the full sheet AND any dense blocks/ICs in **ONE batched call**:
  `ecad_snip_view({ file: rootSch, views: [{ mode: "sheet" }, { mode: "block", block: "mcu_core" }] })` (up to 6 views per call).
- Confirm clean Row 1–3 block framing, readable non-overlapping labels, crisp orthogonal routing, and proper VCC-up / GND-down power stubs.
- **Stage 3 Exit Gate**: `ecad_run_erc` PASS (`0` errors) + clean `ecad_snip_view` sign-off. Ready to transition to PCB Stage 1 (`pico_switch_mode({ target_mode: "pcb", stage: "stage_1_board_sync_dfm" })`).
