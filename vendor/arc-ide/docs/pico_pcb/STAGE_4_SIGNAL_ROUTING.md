# PCB Stage 4: Signal Routing, Autorouting & Congestion Back-Propagation

- **Stage ID**: `stage_4_signal_routing` (Order 4)
- **Subsystem**: PCB
- **Required Tools**: `ecad_edit_pcb`, `ecad_snip_view`, `ecad_nets`
- **Allowed Actions**: `route_trace`, `route_net`, `autoroute`, `add_via`, `fill_zones`, `lint_board`, `auto_repair_board`
- **Backprop Target**: `stage_2_floorplan_placement`

---

## 1. Objective
Route 100% of signal nets with zero acute corners and zero shorts. Execute the official FreeRouting CLI 2.5.0 autorouter, refresh copper zone fills, and enforce closed-loop back-propagation to Stage 2 if unrouted airwires or severe routing congestion occur.

---

## 2. Step-by-Step Execution Protocol

1. **Pre-Route Critical Signals (if applicable)**:
   - For USB High-Speed differential pairs or high-frequency clocks, route critical traces first on `F.Cu` without vias using `ecad_edit_pcb({ pcb_path, action: "route_trace", ... })`.

2. **Execute Native FreeRouting Autorouter**:
   - Run:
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
   - Automatically exports Specctra `.dsn`, runs FreeRouting CLI 2.5.0, and imports `.ses` candidate tracks into an isolated revision.

3. **MANDATORY Copper Re-Flood**:
   - ALWAYS call `ecad_edit_pcb({ pcb_path, action: "fill_zones" })` immediately following autorouting so ground and power planes re-pour cleanly around new tracks and vias.

4. **Verify Layer Routing & Linting**:
   - Inspect top copper: `ecad_snip_view({ mode: "board", view: "pcb_2d", layers: ["F.Cu", "Edge.Cuts"] })`.
   - Inspect bottom copper: `ecad_snip_view({ mode: "board", view: "pcb_2d", layers: ["B.Cu", "Edge.Cuts"] })`.
   - Run `ecad_edit_pcb({ pcb_path, action: "lint_board" })` to audit trace angles (100% octilinear 45°/90°, 0 acute acid traps).

5. **Congestion Back-Propagation Protocol**:
   - If `unrouted_nets_count > 0` or severe congestion is reported, **DO NOT FORCE STAGE 5**.
   - Back-propagate immediately to Stage 2:
     `pico_switch_mode({ target_mode: "pcb", stage: "stage_2_floorplan_placement", reason: "Unrouted nets remain; relaxing component placement" })`.
   - Adjust placement: increase `courtyard_gap_mm`, enable `double_sided` placement, re-orient ICs, enlarge board area, or upgrade stackup from 2-layer to 4-layer, then re-route.

---

## 3. Verification & Exit Gate
- **Linters**: `LINT_006` (Clearance / shorts), `LINT_007` (Acid traps / 45° bends), `LINT_010` (Trace endpoints snap).
- **Exit Criteria**: `unrouted_nets_count == 0`, copper zones refreshed, and 0 short or clearance lint errors.
- **Advance Command**: `pico_switch_mode({ target_mode: "pcb", stage: "stage_5_verification_drc_export" })`
