# Stage 2: Symbol Discovery, Pin Verification & Footprint Binding

- **Stage ID**: `stage_2_symbol_part_selection` (Order 2)
- **Subsystem**: Schematic
- **Required Tools**: `ecad_verify_schematic_parts`, `ecad_search_symbols`, `ecad_get_symbol_info`, `ecad_search_footprints`, `ecad_research_supporting_components`

---

## 1. Objective
Achieve zero component hallucination. Confirm that 100% of symbols exist in official KiCad 9 libraries, record exact pin numbering and electrical pin types, and bind every non-power symbol to a verified `.pretty` footprint string BEFORE placing components.

---

## 2. Step-by-Step Execution Protocol

1. **Batch Symbol Verification**:
   - Use `ecad_verify_schematic_parts({ parts: [...] })` for known symbols (supports up to 32 parts in a single call).
   - For unknown parts, call `ecad_search_symbols({ query })` to locate the exact `Library:Symbol` ID.

2. **Inspect Pinout & Electrical Types**:
   - Call `ecad_get_symbol_info({ lib_id })` for every IC, regulator, transistor, and multi-pin connector.
   - Note exact pin numbers, pin names, and electrical types (`power_in`, `power_out`, `input`, `output`, `bidirectional`, `passive`, `no_connect`).
   - Example pin alignments:
     - AMS1117: `1=GND` (`power_in`), `2=VO` (`power_out`), `3=VI` (`power_in`).
     - USB-C 16-pin: `A4/B4=VBUS`, `A1/B1=GND`, `A5=CC1`, `B5=CC2`, `A6/B6=D+`, `A7/B7=D-`.

3. **Bind Physical Footprints**:
   - Call `ecad_search_footprints({ query })` to verify real KiCad packages:
     - Standard passives: `Capacitor_SMD:C_0603_1608Metric`, `Resistor_SMD:R_0603_1608Metric`.
     - Bulk caps / ICs: `Capacitor_SMD:C_0805_2012Metric`, `Package_TO_SOT_SMD:SOT-223-3_TabPin2`, `Package_SO:SOIC-8_3.9x4.9mm_P1.27mm`.
     - Standard symbols: `Device:R`, `Device:C`, `Device:L`, `Device:LED`, `Device:D_TVS`, `Device:Polyfuse`, `Connector:TestPoint`.

---

## 3. Verification & Exit Gate
- **Linters**:
  - `SCH_LINT_001` (Zero Invention): All symbols must resolve in official KiCad 9 libraries.
  - `SCH_LINT_002` (Footprint Validation): Every non-power symbol must have a real `Library:Footprint`.
  - `SCH_LINT_012` (Annotation): Zero unannotated `?` reference designators.
- **Exit Criteria**: 100% of symbols and footprints verified with zero missing pin mappings.
- **Advance Command**: `pico_switch_mode({ target_mode: "schematic", stage: "stage_3_placement_layout" })`
