# PCB Stage 2: Semantic Floorplanning & Corpus-Calibrated Auto-Placement

- **Stage ID**: `stage_2_floorplan_placement` (Order 2)
- **Subsystem**: PCB
- **Required Tools**: `ecad_edit_pcb`, `ecad_snip_view`, `ecad_nets`, `ecad_visualize`
- **Allowed Actions**: `auto_place_board`, `apply_placement_plan`, `place_footprint`, `move_rotate_footprint`, `set_board_size`, `check_courtyards`, `lint_board`, `auto_repair_board`
- **Backprop Target**: `stage_1_board_sync_dfm`

---

## 1. Objective
Execute corpus-calibrated simulated annealing auto-placement in native Rust. Enforce perimeter connector anchoring, RF antenna edge keepouts, centered non-RF MCUs, decoupling capacitor proximity pinning ($\le 2.5\text{ mm}$), and zero courtyard collisions via 2D OBB SAT checking.

---

## 2. Step-by-Step Execution Protocol

1. **Execute Native Production Auto-Placer**:
   - Call:
     ```json
     {
       "pcb_path": "<path.kicad_pcb>",
       "action": "auto_place_board",
       "params": {
         "side_mode": "auto",
         "edge_margin_mm": 1.5,
         "courtyard_gap_mm": 0.45,
         "grid_step_mm": 0.5
       }
     }
     ```
   - Multi-seed Simulated Annealing optimizes HPWL wirelength, wire crossings, functional proximity, and keepout avoidance.

2. **Corpus Calibration Laws (47-Board Corpus)**:
   - **Connectors**: Distributed along perimeter/corners (`1.4mm`–`4.8mm` from edge) facing outwards.
   - **RF / ESP32**: Positioned at outer edge (`~1.85mm` inset) with antenna extending outward; zero copper poured underneath antenna.
   - **Core MCU**: Centered for balanced omnidirectional fanout with cardinal rotation (`0°`, `90°`, `180°`, `270°`).
   - **Decoupling MLCCs**: Pinned $\le 2.5\text{ mm}$ from IC VDD/GND supply pins.
   - **Buttons & LEDs**: Aligned in clean cardinal rows/columns.
   - **Ripple-Layer & Equal-Pitch Discipline (Calibrated on 10 Real Production Boards — see `PRODUCTION_CORPUS_PLACEMENT_FEATURES.md`)**:
     - **Wavefront Order**: Place biggest anchors first (Core MCU centered, RF modules & USB/connectors at corners/edges), then secondary ICs/regulators by functional block, then concentric ripple waves of decoupling caps, crystals, and passives.
     - **Size-Bucketed Equal Spacing**: Group same-type & same-length parts (`0402`, `0603`, `0805`, `SOD-123`) into shared grid-aligned rows/columns with identical orientation (`>= 93%` same-orientation) and strictly equal pitch (`CV < 5%`).
     - **Space Optimization & Side Allocation**: Use compact `0.35–0.45mm` SMD courtyard gaps targeting `45–65%` board density; keep ICs/connectors/inductors on `F.Cu` and reserve `B.Cu` strictly for low-profile passives (`C`/`R`/`D`/`FB`) when double-sided.
     - **Custom Constraints**: Pass explicit `constraints` (`x_mm`, `y_mm`, `rotation_deg`, `edge`, `side`), `blocks`, `keepouts`, and `proximity_claims` — the Rust placer locks every user/AI-specified rotation, edge, and side across SA, alignment, and compaction.


3. **Courtyard Collision Verification**:
   - Call `ecad_edit_pcb({ pcb_path, action: "check_courtyards" })`.
   - Uses 2D Oriented Bounding Box (OBB) Separating Axis Theorem (SAT) slide-off legalization.
   - MUST report `overlapping_pairs: 0` and `out_of_board_count: 0`.

4. **Visual Inspection**:
   - Inspect top side: `ecad_snip_view({ mode: "board", view: "pcb_2d", side: "top" })`.
   - Inspect bottom side (if double-sided): `ecad_snip_view({ mode: "board", view: "pcb_2d", side: "bottom" })`.

---

## 3. Verification & Exit Gate
- **Linters**: `LINT_003` (Bounds check), `LINT_004` (Courtyard overlap OBB SAT), `LINT_005` / `011` (Keepout clearances).
- **Exit Criteria**: `out_of_board_count == 0`, `check_courtyards == 0` collisions, and visual alignment confirmed.
- **Advance Command**: `pico_switch_mode({ target_mode: "pcb", stage: "stage_3_power_return_planes" })`
