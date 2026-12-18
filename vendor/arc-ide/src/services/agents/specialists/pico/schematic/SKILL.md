---
name: pico-schematic-plan-and-parts
description: Fast 3-Step Schematic Workflow — 1 Deep Research Call + Direct kicad.json Authoring (Auto CDN & Parallel Lint) + 1-Shot ERC & Snip.
---

# Fast 3-Step Schematic Lifecycle

1. **Research + 1 Batched Verify (`deep_web_search` + `ecad_lookup_library`)**:
   - Call `deep_web_search({ mode: "circuit_design", query: "<complete requirements, ICs, rails, interfaces, protection>" })` ONCE, then call ONE batched `ecad_lookup_library({ verify: [{ ref, lib_id, footprint }, ...] })` (`pins_compact` returns exact pin numbers/names in ~0.7s).
2. **Write `others/circuit/kicad.json` Directly**:
   - Author `$schema: "arc-kicad-v2"` with blocks (`row: 1|2`), component `role`s, and mandatory companion passives (`100nF` per IC VDD, bulk caps, `4.7k` I2C pullups, `5.1k` USB-C CC, `10k`+`100nF` EN/NRST). Omit `bounds` and `at_mm` (Rust auto-allocates title-block-safe frames) and list only connected pins in `pins: {}` (omitted pins auto-receive KiCad `no_connect` `X` flags).
   - System automatically downloads missing KiCad CDN libraries/footprints, validates all symbols/pins/footprints/shorts in parallel, and compiles `.kicad_sch`. Fix once via `edit_file` only if linter flags misses.
3. **1-Shot ERC + Visual Snip**:
   - Run `ecad_run_erc({ sch_path, auto_repair: true })` (`0` errors) + `ecad_snip_view({ views: [{ mode: "sheet" }] })`.
