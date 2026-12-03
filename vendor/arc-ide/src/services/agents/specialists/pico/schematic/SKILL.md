---
name: pico-schematic-plan-and-parts
description: Skill 1/3 — Fast 3–4 Step Circuit Lifecycle: Deep Circuit Research + Optional Batched Pin/Type Grounding + Direct kicad.json Synthesis.
---

# Skill 1: Fast 3–4 Step Schematic Lifecycle

## Core Speed Rule — No Footprint Hunting or 1-by-1 Loops
Do **NOT** waste turns checking footprints one-by-one, writing `SCHEMATIC_SPEC.md`, or running PowerShell/grep on `.kicad_mod` / `.kicad_sym` files.

Follow this exact **3–4 step flow** for every new or edited circuit:

### Step 1 — Deep Circuit Research (+ Optional 1-Batch Pin/I/O Grounding)
- On an **existing** project, call `read_file` on `others/circuit/kicad.json` (or `ecad_manage_layout({ action: "list_structure" })`).
- Call `deep_web_search` **ONCE** with `mode: "circuit_design"` and a complete natural-language project requirement describing target ICs/modules, voltage/current rails, sensors/actuators, interfaces, and protection. `mode: "circuit_design"` automatically attaches our mission-critical datasheet-grounded hardware engineering system prompt and returns one verified JSON blueprint (operating parameters, complete BOM with KiCad 9 symbol IDs, PCB footprints, ratings, datasheet calculations, all mandatory dependent external passives, unused pin terminations, and complete pin-to-pin netlist) without truncation.
- **Pin Numbers & Pin I/O Types (Avoid Imaginary Pins)**: If you are unsure of the exact pin numbers, pin names, or pin electrical types (`power_in`, `power_out`, `input`, `output`, `bidirectional`, `passive`) of any IC or connector, run **ONE** batched `ecad_lookup_library({ queries: [...], kind: "symbol", include_pins: true })` or `lib_ids: [...]` call (in parallel with `deep_web_search`). Never guess pin numbers — and never loop 1-by-1 over parts or footprints.

### Step 2 — Write `others/circuit/kicad.json` Directly (Auto-Checked in Parallel)
- **Block `row` & Component `role` Rules**: Each block's `"row"` must be `1` (Power/Input), `2` (MCU/Core/Sensors), or `3` (Drivers/Connectors/Decoupling/IO). Each component's `"role"` should be one of: `"main_ic"`, `"power"`, `"connector"`, `"crystal"`, `"input"`, `"input_series"`, `"protection"`, `"pullup"`, `"pulldown"`, `"shunt"`, `"decoupling"`, `"series"`, `"output"`, `"led_indicator"`, `"driver"`, or `"testpoint"`.
- Combine the `deep_web_search` data (and pin data if queried) with your hardware knowledge and write/edit `others/circuit/kicad.json` (`$schema: "arc-kicad-v2"`) in **ONE** call, including all mandatory supporting passives (`100nF` decoupling per IC `VDD`, bulk caps, dual `5.1kΩ` on USB-C `CC1`/`CC2`, `4.7kΩ` I2C pull-ups, `10kΩ`+`100nF` on `NRST`/`EN`, LED resistors, `"NC"` on unused pins).
- **Automatic Super-Parallel System Check**: Every `write_file` / `edit_file` on `kicad.json` automatically runs our native Rust validator across ALL symbols (`LINT_KJ_003`), pin numbers & types (`LINT_KJ_004`), PCB footprints (`LINT_KJ_008`), nets & shorts (`LINT_KJ_009`/`010`, `SCH_LINT_*`, `ERC-*`) and compiles `.kicad_sch` atomically, reporting immediately whether everything is OK or listing exact errors + `valid_pins` / `suggestions`.

### Step 3 — Patch Only Flagged Issues (If Any)
- If the hook reports any missing symbol, wrong pin, missing footprint, or net error, fix it once via `edit_file` on `others/circuit/kicad.json` (re-checks & re-compiles automatically).

### Step 4 — 1-Shot ERC & Visual Sign-Off
- Run `ecad_run_erc({ sch_path: rootSch, auto_repair: true })` (0 errors) + batched `ecad_snip_view({ views: [{ mode: "sheet" }] })`. Done!
