# Stage 1: Fast Deep Circuit Research -> Direct `kicad.json` Synthesis

## 1. Purpose
Complete new or edited schematic research in **one** `deep_web_search({ mode: "circuit_design" })` call (plus optional 1-batch `ecad_lookup_library({ kind: "symbol", include_pins: true })` only if exact pin numbers or I/O types are needed), then write `others/circuit/kicad.json` directly so the native Rust linter validates all KiCad 9 symbols, pins, footprints, and nets in parallel.

## 2. Fast-Path Steps
1. **If editing an existing project:** Inspect `others/circuit/kicad.json` via `read_file` or `ecad_manage_layout({ action: "list_structure" })`.
2. **Run ONE `deep_web_search` call with `mode: "circuit_design"`:**
   - Ask in clear natural language for the circuit architecture, target parts, power rails, and pin connections.
   - Setting `mode: "circuit_design"` automatically appends exact KiCad 9 schematic symbol IDs, PCB footprints, supporting passives (decoupling caps, pull-ups/pull-downs, reset/LED resistors, protection), and `arc-kicad-v2` JSON expectations.
   - If you need exact pin numbers or pin electrical types (`power_in`, `power_out`, `input`, `output`, `bidirectional`, `passive`) for any part so you never write imaginary pins, call `ecad_lookup_library({ queries: [...], kind: "symbol", include_pins: true })` ONCE in parallel.
3. **Write `others/circuit/kicad.json` directly via `write_file` / `edit_file`:**
   - Do NOT loop 1-by-1 over parts or manually grep footprints.
   - The post-write Rust hook automatically checks all symbols (`LINT_KJ_003`), pins (`LINT_KJ_004`), footprints (`LINT_KJ_008`), nets & electrical shorts (`LINT_KJ_009`/`010`, `SCH_LINT_*`, `ERC-*`) in parallel, returning `OK` or exact `valid_pins`/`suggestions` to fix in 1 edit.

## 3. Advance to Verification
- Once `kicad.json` compiles cleanly, run `ecad_run_erc({ sch_path: rootSch, auto_repair: true })` and batched `ecad_snip_view({ views: [...] })`.
