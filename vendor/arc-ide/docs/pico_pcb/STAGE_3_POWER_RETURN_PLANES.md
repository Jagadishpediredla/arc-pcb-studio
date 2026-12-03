# PCB Stage 3: Power Distribution & Ground Return Planes

- **Stage ID**: `stage_3_power_return_planes` (Order 3)
- **Subsystem**: PCB
- **Required Tools**: `ecad_edit_pcb`, `ecad_snip_view`
- **Allowed Actions**: `add_zone`, `add_keepout_zone`, `fill_zones`, `pour_empty_space_gnd_flood`, `add_via`, `route_trace`, `route_net`, `lint_board`
- **Backprop Target**: `stage_2_floorplan_placement`

---

## 1. Objective
Establish an unbroken low-impedance ground reference plane, route high-current and logic power distribution per IPC-2152, clip copper around RF antenna keepout zones, and add thermal and stitching vias.

---

## 2. Step-by-Step Execution Protocol

1. **Pour Solid Ground Reference Plane**:
   - For 2-layer boards: Pour unbroken `GND` copper flood on `B.Cu` (and optional `F.Cu` flood).
   - For 4-layer boards: Assign `In1.Cu` to continuous `GND`, and `In2.Cu` to the primary power plane (`+3V3` / split `+5V`).
   - Call `ecad_edit_pcb({ pcb_path, action: "add_zone", params: { net_name: "GND", layer: "B.Cu" } })` or `pour_empty_space_gnd_flood`.
   - Ensure copper flood is clipped outside any RF/ESP32 antenna keepout boxes.

2. **Compute Real Clearances**:
   - Call `ecad_edit_pcb({ pcb_path, action: "fill_zones" })` to calculate true copper clearance around pads, tracks, and cutouts.

3. **IPC-2152 Conductor Sizing**:
   - Logic power rails (`+3V3`, `+5V`, `VBUS`): Trace width $\ge 0.50\text{ mm}$.
   - High-current power rails ($> 1\text{A}$): Trace width $\ge 0.85\text{ mm}$–$1.5\text{ mm}$.

4. **Targeted Stitching & Thermal Vias (AI-Managed)**:
   - Add `GND` stitching/thermal vias deliberately (`add_via` or `pour_empty_space_gnd_flood` with `stitch_vias: true`) ONLY where needed: adjacent to decoupling capacitor GND pads, exposed thermal pads, high-current transitions ($N \ge \lceil I_{peak} / 1.5\text{A} \rceil$), or RF fences — never spam blind via grids across small boards.
   - Standard via size: `0.60mm` pad diameter / `0.30mm` drill.

5. **Lint Verification**:
   - Run `ecad_edit_pcb({ pcb_path, action: "lint_board" })` to confirm zero `LINT_008` (annular ring) or `LINT_009` (power necking) violations.

---

## 3. Verification & Exit Gate
- **Linters**: `LINT_008` (Via annular ring), `LINT_009` (Power width IPC-2152), `LINT_011` (Keepout clipping), `LINT_013` (Thermal relief).
- **Exit Criteria**: Ground and power planes filled, stitching vias placed, and 0 power/via lint errors.
- **Advance Command**: `pico_switch_mode({ target_mode: "pcb", stage: "stage_4_signal_routing" })`
