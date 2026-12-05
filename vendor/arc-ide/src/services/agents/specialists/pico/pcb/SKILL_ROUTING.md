# PICO PCB Routing & Incremental Re-Route Reference

- **Primary Flow**: `ecad_edit_pcb({ pcb_path, action: "auto_layout" })` already runs Rust FastRoute + 45-deg chamfering + empty-space GND flood + zone refill.
- **After Moving/Flipping Components**: Pass `reroute: true` to `move_rotate_footprint` / `flip_footprint` / `transform_components`, or call `ecad_edit_pcb({ pcb_path, action: "batch", steps: [{ action: "route_net", params: { net: "<NET>" } }, { action: "fill_zones", params: {} }] })` (or `autoroute` with `{ incremental: true, apply: true }`).
- **Keepout & Custom Copper Rules**: `add_keepout_zone` (for antenna/HV clearance), `set_design_rules` (`dfm_profile: "jlcpcb_2layer" | "jlcpcb_4layer"`), `route_diff_pair`.
