# PICO PCB Visual Verification, Silkscreen & DRC Gate

1. **Silkscreen & Board Text**: Use `add_board_text`, `edit_board_text`, `delete_board_text`, and `inspect_layer_items` on `F.SilkS`, `B.SilkS` (auto-mirrored), `F.Cu`, `F.Mask`. Keep text `>= 0.85mm` tall off pads/vias.
2. **Courtyard & Layer Snips (`ecad_snip_view`)**:
   - **Always inspect Courtyard (`layers: ["F.CrtYd", "Edge.Cuts"]`)** first for a clean component-by-component placement overview.
   - Also inspect copper/silk (`layers: ["F.Cu", "F.SilkS", "Edge.Cuts"]`) + 3D (`pcb_3d` `top`, `iso`, `bottom`).
3. **DRC & Parity Hard Gate**:
   - `ecad_run_drc({ pcb_path, schematic_parity: true })` MUST report `error_count == 0` and `unconnectedCount == 0`.
   - If DRC fails and cannot be resolved automatically, inspect `unresolved_positions` (`rule`, `desc`, `pos_mm: [x, y]`, `items`) and report exact error coordinates clearly.
4. **Export**: When requested and DRC passes, call `ecad_export({ pcb_path, targets: ["gerbers", "drill", "bom_csv", "pos_csv", "step"] })`.
