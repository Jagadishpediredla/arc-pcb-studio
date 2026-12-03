# Stage 4: Orthogonal Wiring, Rail Buses, PWR_FLAG & Nets

- **Stage ID**: `stage_4_wiring_connectivity` (Order 4)
- **Subsystem**: Schematic
- **Required Tools**: `ecad_connect_wire`, `ecad_nets`, `ecad_build_schematic_block`, `ecad_optimize_schematic_labels`, `ecad_verify_subcircuit_vectors`, `ecad_edit_schematic_sexpr`, `ecad_snip_view`, `ecad_get_summary`, `ecad_get_schematic_ast`

---

## 1. Objective
Complete 100% of pin-to-pin wires, rail buses, and net labels with strictly orthogonal Manhattan routing, explicit junction dots at T-intersections, outward-facing signal labels, `PWR_FLAG` termination, and complete companion subcircuit electrical vectors.

---

## 2. Step-by-Step Execution Protocol

1. **Power & Ground Rail Buses**:
   - Merge multiple supply pins (`+5V`, `+3V3`, `VDD`) onto a horizontal rail with `(junction (at X Y))` tokens and a single upward-pointing `power:*` symbol.
   - Merge ground pins onto a bottom horizontal rail with junction dots and a downward-pointing `power:GND` symbol.

2. **Automatic `PWR_FLAG` Injection**:
   - KiCad ERC treats external connectors and battery terminals as passive, which triggers `power_pin_not_driven` on connected ICs.
   - Pass `power_flag_nets: ["+5V", "GND"]` on the power entry block, or use `ecad_nets({ action: "attach_power", rail: "PWR_FLAG", target: "U1.8" })`.

3. **Outward Net Labels (Zero Crossings)**:
   - Left-side IC pins extend left with `180°` `(justify right)` labels.
   - Right-side IC pins extend right with `0°` `(justify left)` labels.
   - Net labels must NEVER cross or touch component bodies or wires.

4. **Subcircuit Vector Verification**:
   - Run `ecad_verify_subcircuit_vectors({ sch_path })` to audit:
     - Reset switch loop: SW1 tactile switch bridged to pull-up resistor and MCU `NRST` pin.
     - Crystal loop: Y1 crystal pins connected to MCU OSC_IN/OSC_OUT with load capacitors to GND.
     - LED loop: MCU GPIO pin connected to current-limiting resistor and LED anode/cathode to GND.

5. **Unused Pin Discipline**:
   - Every active circuit pin must be connected.
   - Intentionally unused pins must receive KiCad `(no_connect ...)` markers to eliminate floating pin ERC warnings.

---

## 3. Verification & Exit Gate
- **Linters**:
  - `SCH_LINT_005`: 100% Manhattan orthogonal wiring (0 diagonal segments).
  - `SCH_LINT_006`: Zero dangling unconnected wire stubs.
  - `SCH_LINT_007`: Zero floating unconnected pins.
  - `SCH_LINT_009`: All driven power rails terminated with `PWR_FLAG`.
  - `SCH_LINT_014` / `ERC-SUBCIRCUIT-VECTOR-INCOMPLETE`: 100% of functional subcircuit vectors complete.
- **Exit Criteria**: All nets verified end-to-end via `ecad_nets` and `ecad_verify_subcircuit_vectors` with 0 floating pins.
- **Advance Command**: `pico_switch_mode({ target_mode: "schematic", stage: "stage_5_verification_erc_gate" })`
