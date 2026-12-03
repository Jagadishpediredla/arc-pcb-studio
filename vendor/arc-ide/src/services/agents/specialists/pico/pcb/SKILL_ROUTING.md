# PICO PCB Sub-Skill 2: Power Planes, Autorouting & Congestion Back-Propagation (Stages 3–4)

> Grounded in IPC-2152 current-carrying guidelines and 47 production KiCad boards
> (median signal track `0.25mm`, logic power `0.50mm`, standard via `0.60mm` pad / `0.30mm` drill).

---

## Stage 3: Power Distribution & Continuous Ground Return Planes (`stage_3_power_return_planes`)

1. **Unbroken Ground Reference Plane**:
   - Pour a solid `GND` copper zone on `B.Cu` (2-layer) or `In1.Cu` (4-layer) via `ecad_edit_pcb({ pcb_path, action: "add_zone", params: { net_name: "GND", layer: "B.Cu" } })`, keeping clear of any RF/ESP32 antenna keepout region.
   - On 4-layer boards, assign `In2.Cu` to the primary power plane (`+3V3` / split `+5V`/`+3V3`) and `In1.Cu` to unbroken `GND`.
   - Always call `fill_zones` to compute true copper clearance around pads and cutouts.
2. **IPC-2152 Power Rail Widths & Stitching Vias**:
   - Logic power rails (`+3V3`, `+5V`, `VBUS`): **`>= 0.50mm`** trace width.
   - High-current power/motor/buck rails (`VIN`, `VBAT`, `SW` node): **`>= 0.85mm–1.50mm`** (wide, short, low-inductance loops; minimize `dI/dt` loop area on switching regulators).
   - Add targeted `GND` stitching & thermal vias deliberately (`add_via` with `0.60mm` outer diameter / `0.30mm` drill, annular ring `>= 0.15mm`) ONLY where needed — adjacent to decoupling capacitor ground pads, exposed IC thermal pads, high-current return paths (`N_vias >= ceil(I_peak / 1.5A)`), or RF edge fences. Never spam redundant via grids across small simple boards.
   - **Exit Gate**: `GND` zone poured & filled cleanly, power rails properly sized, `0` annular-ring (`LINT_008`) or power-necking (`LINT_009`) errors -> advance to `stage_4_signal_routing`.

---

## Stage 4: Critical Signals, Bundled Rust `fastroute` Autorouter & Back-Propagation (`stage_4_signal_routing`)

1. **Route & Audit Section-by-Section on Large Boards**:
   - Inspect `summarize_board_sections` first to prioritize internal section nets (`SEC_POWER` short switching loops -> `SEC_TIMING_XTAL` / RF -> `SEC_MCU_CORE` local fanouts -> `SEC_SENSOR_*` -> cross-section buses), leaving long `GND` returns for planes/stitching.
   - Pre-route ultra-short `F.Cu` 0-via traces for crystal oscillators, feedback dividers, and matched-length differential pairs (`USB D+/D-` 90Ω) using `route_trace` / `route_diff_pair` before invoking the autorouter so critical signal integrity stays pristine (and any pre-routed traces remain locked when running selective `route_nets` / `exclude_nets` in `fast-router-rs`).
2. **Execute Embedded In-Process Rust `fastroute` Autorouter**:
   ```json
   {
     "pcb_path": "<path.kicad_pcb>",
     "action": "autoroute",
     "params": {
       "timeout_secs": 90,
       "max_passes": 40,
       "apply": true
     }
   }
   ```
   - The embedded Rust FastRoute engine exports Specctra `.dsn`, runs in-process with multi-start parallel optimization, imports `.ses` into an isolated candidate board, verifies KiCad DRC & schematic parity, and reports `unrouted_nets_count` + `backprop_hint`.
3. **Mandatory Post-Routing Zone Refill & Layer-by-Layer Audit**:
   - ALWAYS call `ecad_edit_pcb({ pcb_path, action: "fill_zones" })` right after routing so `GND`/power planes cleanly re-pour around newly placed tracks and vias!
   - Run `lint_board` to verify `0` shorts (`LINT_006`), `0` acute acid-trap angles (`LINT_007`, 100% octilinear 45° bends), and `0` dangling trace ends (`LINT_010`/`LINT_014`).
   - Visually inspect copper layers via:
     - `ecad_snip_view({ mode: "board", view: "pcb_2d", layers: ["F.Cu", "Edge.Cuts"] })`
     - `ecad_snip_view({ mode: "board", view: "pcb_2d", layers: ["B.Cu", "Edge.Cuts"] })`
4. **Structured Back-Propagation Protocol (When Routing Fails or Congests)**:
   - If `unrouted_nets_count > 0` OR `backprop_hint` recommends placement relaxation:
     1. **DO NOT skip ahead to Stage 5!**
     2. Snip the congested component cluster (`ecad_snip_view({ mode: "component", view: "pcb_2d", ref: "U1" })`) to diagnose why nets failed (pin escape blocked, narrow channel, rotated IC).
     3. Back-propagate explicitly:
        `pico_switch_mode({ target_mode: "pcb", stage: "stage_2_floorplan_placement", reason: "Back-propagating: N unrouted nets in congested region" })`
     4. Apply a real structural fix: rotate IC/header to untangle ratsnest, increase `courtyard_gap_mm` (`0.5mm`), enable `side_mode: "double_sided"`, expand `set_board_size` by 10–20%, or step up `2 -> 4` copper layers (`set_copper_layers`).
     5. Re-run `auto_place_board` -> `fill_zones` -> `autoroute` -> `fill_zones` until `unrouted_nets_count == 0`.
   - **Exit Gate**: `unrouted_nets_count == 0`, zones refilled after routing, `0` short/clearance/acid-trap errors -> advance to `stage_5_verification_drc_export`.
- Use `ecad_nets({ action: "overview", domain: "pcb", unrouted_only: true })` or `ecad_nets({ action: "verify_parity" })` right after `autoroute` + `fill_zones` to verify 100% physical copper net completion against the schematic.

### Keepout Rule-Areas & Obstacle-Aware Single-Net Routing
- Create real KiCad RF antenna / HV isolation rule areas via `ecad_edit_pcb({ pcb_path, action: "add_keepout_zone", params: { layer: "F.Cu", layers: ["F.Cu", "B.Cu"], points: [[x1,y1], ...], no_pour: true, no_tracks: true, no_vias: true } })` BEFORE `fill_zones`.
- For critical individual nets or manual cleanup, prefer `ecad_edit_pcb({ pcb_path, action: "route_net", params: { net: "USB_DP" } })` (embedded in-process Rust `fast-router-rs` single-net routing with all other nets locked) over blind point-to-point `route_trace`.
- `autoroute` runs embedded in-process Rust FastRoute and verifies via `kicad-cli pcb drc --refill-zones`.

## Strict 45° Octilinear Routing & Empty-Space GND Flood (WP-3 Rules)
- **Strict 100% Zero 90° Bends & Zero Acute Traps (`LINT_015_ORTHOGONAL_90_CORNER`)**: 100% of trace bends must be `45°` mitered/chamfered corners (`>= 135°` interior angle); ZERO raw `90°` L-bends or `< 90°` acute traps. Run `gloss_routes` (to simplify redundant staircase jogs with exact integer-nm clearance) -> `chamfer_traces` (`miter_mm: 0.65`) -> `add_teardrops` (pad/via drill-breakout fillets) -> `fill_zones` after routing.
- **IPC-2152 Trace Widths**: Signal `0.20mm`, logic power rails `>= 0.40mm`, high-current rails `>= 0.80mm`.
- **Empty-Space GND Flood (`LINT_016_MISSING_GND_FLOOD`)**: Run `ecad_edit_pcb({ pcb_path, action: "pour_empty_space_gnd_flood" })` to pour clean `GND` copper zones on `B.Cu + F.Cu` (2-layer) or `In1.Cu/In2.Cu + outer pours` (4-layer). Stitching vias are NOT added automatically by default — pass `params: { stitch_vias: true }` (or place targeted vias via `add_via`) ONLY when RF shielding, thermal dissipation, or multi-amp return paths genuinely require stitching.
