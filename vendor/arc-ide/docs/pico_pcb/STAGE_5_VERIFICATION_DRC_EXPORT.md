# PCB Stage 5: Silkscreen Branding, 3D Physical Inspection, DRC & Export

- **Stage ID**: `stage_5_verification_drc_export` (Order 5)
- **Subsystem**: PCB
- **Required Tools**: `ecad_run_drc`, `ecad_nets`, `ecad_edit_pcb`, `ecad_export`, `ecad_snip_view`, `ecad_visualize`, `snip_ui`
- **Allowed Actions**: `place_silkscreen_refs`, `add_board_silkscreen`, `auto_silkscreen_and_3d_audit`, `inspect_pcb_ast_context`, `lint_board`, `evaluate_stage_gate`, `auto_repair_board`, `render_layer_snapshots`, `export_fastfab_bundle`, `audit_evidence`
- **Backprop Target**: `stage_2_floorplan_placement`

---

## 1. Objective
Final production sign-off. Add product title and connector pin silkscreen branding (clear of exposed pads), perform mandatory 3-angle 3D visual verification (`top`, `iso`, `bottom`), pass official KiCad CLI DRC with 0 errors and 0 unrouted nets, and export manufacturing deliverables.

---

## 2. Step-by-Step Execution Protocol

1. **Board Silkscreen & Pin Callouts**:
   - Call:
     ```json
     {
       "pcb_path": "<path.kicad_pcb>",
       "action": "add_board_silkscreen",
       "params": {
         "title": "Board Name",
         "revision": "v1.0",
         "layer": "F.SilkS",
         "labels": [{ "text": "GND", "point_mm": [x, y], "layer": "F.SilkS" }]
       }
     }
     ```
   - Rules: Font height $\ge 0.85\text{ mm}$, stroke $\ge 0.15\text{ mm}$, `B.SilkS` text auto-mirrored, zero silkscreen over exposed copper pads (`LINT_012`).

2. **Full 14-Rule PCB AST Linter Audit**:
   - Run `ecad_edit_pcb({ pcb_path, action: "lint_board" })`.
   - Must report 0 errors across `LINT_001` through `LINT_014`.

3. **Mandatory 3-Angle 3D Physical Inspection**:
   - Inspect top 3D view: `ecad_snip_view({ mode: "board", view: "pcb_3d", preset: "top" })`.
   - Inspect isometric 3D view: `ecad_snip_view({ mode: "board", view: "pcb_3d", preset: "iso" })`.
   - Inspect bottom 3D view: `ecad_snip_view({ mode: "board", view: "pcb_3d", preset: "bottom" })`.
   - Confirm 3D package models sit flat, connectors align cleanly with edges, and no 3D mechanical body overlaps exist.

4. **Official KiCad CLI DRC Hard Gate**:
   - Run:
     ```json
     {
       "pcb_path": "<path.kicad_pcb>",
       "schematic_parity": true,
       "dfm_profile": "jlcpcb_2layer"
     }
     ```
   - MUST return `passed: true`, `error_count: 0`, and `unroutedNetsCount: 0`.

5. **Manufacturing Export (Gerbers / Drill / FastFab)**:
   - Call `ecad_export({ pcb_path, export_types: ["gerbers", "drill", "bom", "cpl", "step"] })` or `ecad_edit_pcb({ pcb_path, action: "export_fastfab_bundle" })`.

---

## 3. Verification & Exit Gate
- **Linters**: Official `kicad-cli pcb drc` PASS (0 errors, 0 unrouted nets), 14-rule PCB AST linter PASS (0 errors), Evidence Guard activeBoardHash match.
- **Exit Criteria**: Silkscreen applied, 3D visual crops confirmed across 3 angles, and DRC passed 100%. Design is ready for fabrication.
- **Status**: Complete (`ALL_GOOD_COMPLETED`).
