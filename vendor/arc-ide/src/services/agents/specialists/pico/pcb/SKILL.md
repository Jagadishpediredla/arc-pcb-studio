# PICO PCB Skill: UI-Parity Auto Layout, `pcb.json`, Individual Edits & Courtyard Inspection

## 1. Start With One-Shot `auto_layout`
Call `ecad_edit_pcb({ pcb_path, action: "auto_layout", params? })` first. It executes the full UI Auto Layout pipeline automatically (schematic sync, optimal board sizing, placement, GND pour, 45-deg octilinear routing, non-overlapping silkscreen refs, 3D GLB, and DRC parity check).
- Keep defaults (`top_only`/`double_sided` auto policy, `balanced` density, `auto` layers) unless the user requests specific `side_mode`, `density_mode`, or `copper_layers_mode`.
- Check live stage/timings via `ecad_workspace_state`.

## 2. Surgical Per-Component, Silkscreen & `pcb.json` Control
- Inspect/edit `pcb.json` (`w_mm`, `h_mm`, `x`, `y`, `rot`, `layer`, `locked`, `silkscreen[]`) or call:
  - `move_rotate_footprint` / `nudge_footprint` / `flip_footprint` / `transform_components` (add `reroute: true` to incrementally re-route moved parts).
  - `add_board_text` / `edit_board_text` / `delete_board_text` / `inspect_layer_items` for company names, revision labels, or custom silk/copper/mask text.
  - `set_board_size` (natively updates `Edge.Cuts` in Rust; pass `mounting_holes: true` only when screw holes are mechanically needed).

## 3. Layer Photography (`F.CrtYd` Courtyard Overview) & DRC Gate
- Use `ecad_snip_view` with `views[]` covering:
  - **Courtyard Layer (`layers: ["F.CrtYd", "Edge.Cuts"]` and `["B.CrtYd", "Edge.Cuts"]`)**: high-level component position & bounding-box overview.
  - Copper + Silk (`layers: ["F.Cu", "F.SilkS", "Edge.Cuts"]`) and 3D presets (`top`, `iso`, `bottom`).
- Run `ecad_run_drc({ pcb_path, schematic_parity: true })`. If errors remain, report exact `unresolved_positions` (`rule`, `desc`, `pos_mm`).
