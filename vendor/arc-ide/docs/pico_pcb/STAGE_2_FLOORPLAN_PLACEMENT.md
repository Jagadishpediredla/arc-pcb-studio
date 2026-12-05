# PCB Stage 2: Component Placement & `pcb.json`
Inspect `pcb.json` or `ecad_snip_view({ view: "pcb_2d", layers: ["F.CrtYd", "Edge.Cuts"] })` (Courtyard layer gives a high-level placement overview). Adjust individual parts with `move_rotate_footprint`, `nudge_footprint`, `flip_footprint`, or `transform_components` (`reroute: true` optional).
