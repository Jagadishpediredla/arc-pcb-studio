# PICO PCB Sub-Skill 3: Silkscreen Branding, 2D/3D Visual Inspection, DRC & Export (Stage 5)

> Final production sign-off stage. Combines crisp silkscreen/board branding, layer-by-layer 2D inspection,
> **mandatory 3-angle 3D physical verification (`top`, `iso`, `bottom`)**, official KiCad DRC (`0` errors, `0` unrouted),
> and manufacturing export.

---

## 1. Silkscreen Polish, Board Title, Revision & Pin Labels

- Add clean product branding and connector pin labels via `ecad_edit_pcb`:
  ```json
  {
    "pcb_path": "<path.kicad_pcb>",
    "action": "add_board_silkscreen",
    "params": {
      "title": "BOARD NAME",
      "revision": "Rev 1.0",
      "subtitle": "5V USB-C / 3V3",
      "layer": "F.SilkS",
      "labels": [
        { "text": "USB-C", "x_mm": 110, "y_mm": 108, "layer": "F.SilkS", "height_mm": 1.0 }
      ]
    }
  }
  ```
- Silkscreen rules (`LINT_012` / `LINT_013`):
  - Text height `>= 0.85mm` (1.0–1.5mm for board title), stroke width `>= 0.15mm`.
  - Any text placed on `B.SilkS` is automatically mirrored for correct physical reading from the bottom side.
  - Zero silkscreen overlapping exposed copper pads, vias, or mounting holes.

---

## 2. Batched Silkscreen, 3D Mechanical Audit & 14-Rule Rust AST Linter (1 Call)

Run silkscreen placement, board branding, 3D mechanical audit, and 14-rule AST linting in **ONE batched `ecad_edit_pcb` call**:
```json
{
  "pcb_path": "<path.kicad_pcb>",
  "action": "batch",
  "steps": [
    { "action": "place_silkscreen_refs", "params": { "height_mm": 0.95, "thickness_mm": 0.15 } },
    { "action": "add_board_silkscreen", "params": { "title": "BOARD NAME", "revision": "Rev 1.0", "layer": "F.SilkS" } },
    { "action": "auto_silkscreen_and_3d_audit", "params": { "max_enclosure_height_mm": 15 } },
    { "action": "lint_board" }
  ]
}
```
- Confirm `0` errors across `LINT_001..LINT_014` + WP-4 silkscreen (`LINT_017..019`), `zero_pad_overlap == true`, `zero_body_overlap == true`, `zero_silk_overlap == true`, `body_3d_collisions == 0`, `tht_protrusion_collisions == 0`, and `within_enclosure_limit == true` (`apply: true` persists zero-overlap silkscreen directly into `.kicad_pcb`).

---

## 3. Mandatory 2D + 3-Angle 3D Visual Inspection in ONE Batched Call (`ecad_snip_view`)

Inspect 2D faces AND all **three mandatory 3D angles (`top`, `iso`, `bottom`)** in **ONE batched `ecad_snip_view` call** (up to 6 views per call):
```json
{
  "file": "<path.kicad_pcb>",
  "views": [
    { "mode": "board", "view": "pcb_2d", "side": "top" },
    { "mode": "board", "view": "pcb_2d", "side": "bottom" },
    { "mode": "board", "view": "pcb_3d", "preset": "top" },
    { "mode": "board", "view": "pcb_3d", "preset": "iso" },
    { "mode": "board", "view": "pcb_3d", "preset": "bottom" }
  ]
}
```
- **Top 3D**: Every component sits cleanly INSIDE `Edge.Cuts`, connectors face outward along edges, RF antenna has clear keepout, LEDs/buttons aligned, silkscreen crisp.
- **Isometric 3D**: Verify mechanical heights and clearances between tall parts (USB-C, headers, inductors, switches, electrolytics).
- **Bottom 3D**: Clean bottom copper/mask, THT pins, low-profile `B.Cu` passives, properly mirrored `B.SilkS`.
- **Visual Feedback Loop**: If ANY view reveals interference, misalignment, or clipped silkscreen, back-propagate to `stage_2_floorplan_placement` or update `add_board_silkscreen`, re-fill/re-route if parts moved, and re-verify!

---

## 4. DRC Hard Gate (with Auto Net Parity) & Batched Manufacturing Export

1. Run official DRC with schematic parity (automatically verifies 100% net/pin parity between all `.kicad_sch` sheets and `.kicad_pcb`, DFM, and AST rules):
   `ecad_run_drc({ pcb_path, schematic_parity: true, dfm_profile: "jlcpcb_2layer" })`
   - **Hard Gate**: MUST pass with `error_count == 0` and `unroutedNetsCount == 0`. Never fake or bypass a failed DRC.
2. Export ALL manufacturing deliverables in **ONE batched `ecad_export` call** when requested:
   `ecad_export({ pcb_path, targets: ["gerbers", "drill", "bom_csv", "pos_csv", "step"] })` (or `export_fastfab_bundle` / `audit_evidence` via `ecad_edit_pcb`).
3. **End-to-End User Iteration**: If the user asks to swap a part, add a circuit block, or change board dimensions/side preference, seamlessly update the schematic (re-verify ERC), re-sync the PCB, re-place/route, and re-verify 3D + DRC!

---

## 5. Multi-Layer Copper/Mask Text & Electrical Semantic Verification
- **Arbitrary Copper / Solder-Mask / Silkscreen Naming**: Use `add_board_text`, `edit_board_text`, `delete_board_text`, and `inspect_layer_items` to write/inspect labels or exposed mask openings on `F.Cu`, `B.Cu`, `F.Mask`, `B.Mask`, `F.SilkS`, or `B.SilkS`, then visually verify in both `pcb_2d` (`layers: ["F.Cu", "F.Mask", "Edge.Cuts"]` / `["B.Cu", "B.Mask", "Edge.Cuts"]`) and `pcb_3d` (`top`, `bottom`).
- **Semantic Electrical & Exact-nm Physical Audit (`semantic_verify_board`)**: Run `ecad_edit_pcb({ pcb_path, action: "semantic_verify_board" })` to verify decoupling capacitor proximity (`<= 2.5–6.0mm` from IC VDD/GND pins), 0 remaining 90° bends, 0 unrouted nets, hole-to-hole drill wall clearance (`>= 0.25mm`), solder mask sliver bridges (`>= 0.08mm`), zero copper intrusion inside RF/antenna keepout zones, and closed `Edge.Cuts` outline beyond standard DRC.
