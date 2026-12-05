# PCB Stage 5: Silkscreen, Layer Photos, DRC & Export
Use `add_board_text` / `edit_board_text` / `delete_board_text` / `inspect_layer_items` for silk/copper text. Capture `ecad_snip_view` (`F.CrtYd`, `F.Cu`+`F.SilkS`, `pcb_3d` `top`/`iso`/`bottom`), verify `ecad_run_drc` (0 errors; report exact `unresolved_positions` if any remain), and export with `ecad_export({ targets })`.
