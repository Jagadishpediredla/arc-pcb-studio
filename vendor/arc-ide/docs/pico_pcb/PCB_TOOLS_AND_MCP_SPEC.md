# PCB Tools & MCP Specification (`arc-kicad-mcp` + Native Rust PCB Engine + `pcbnew_worker.py`)

> **Subsystem**: `pico/pcb` (`arc-pcb` + `arc-3d` + native Rust `crate::pcb` + `kicad-cli` + `pcbnew_worker.py`)  
> **Architecture Principle**: Agents propose high-level semantic engineering actions; deterministic Rust / Python `pcbnew` tools execute them; independent validators & Evidence Guard verify results.

---

## 1. Execution Stack Architecture

```
PicoAgent (Level-1 Orchestrator -> Level-2 PCB Tools -> Level-3 Stage Gate)
   ├── pico_switch_mode / pico_load_skill   (In-process stage & skill manager)
   ├── ecad_search_footprints               (arc-kicad-mcp -> sym_lib.rs)
   ├── ecad_edit_pcb                        (arc-kicad-mcp -> mcp_pcb.rs -> pcbnew_worker.py + crate::pcb)
   ├── ecad_run_drc                         (kicad-cli pcb drc + ecadDfmProfiles)
   ├── ecad_export                          (kicad-cli Gerbers/Drill/BOM/POS/STEP + FastFab)
   └── ecad_visualize / snip_ui             (Pcb2DViewer / Pcb3DViewer camera bridge)
```

### Dual Execution Path in `src-tauri/src/ecad/mcp_pcb.rs`
1. **KiCad Bundled Python SWIG (`pcbnew_worker.py`)**:
   - Invoked synchronously over JSON stdin/stdout pipe (`run_worker_sync`) or asynchronously (`run_pcbnew_worker`).
   - Resolves `KICAD_PYTHON_PATH`, `ARC_PCBNEW_WORKER`, bundle `resources/ecad/pcbnew_worker.py`, or `install::detect_kicad_installations()`.
   - Executes real `pcbnew` board geometry, netlist binding, track routing, copper zone pours (`ZONE_FILLER`), and courtyard checks.
2. **Native Rust S-Expression Engine (`src-tauri/src/pcb/*`)**:
   - Enriches `pcb_get_board_info` with live 14-rule AST+OBB-SAT lint scores (`sexpr_lint_score`) and 35-corpus empirical feature metrics (`corpus_features`).
   - Provides deterministic pure-Rust fallback for headless / CLI-absent environments (`create_board`, `check_courtyards`) AND directly executes ARC verification/repair/fab actions:
     - `lint_board` (`sexpr_linter::lint_raw_and_semantic_pcb`)
     - `evaluate_stage_gate` (5-gate `PcbOrchestrator` + `corpus_extractor`)
     - `auto_repair_board` (bounded `RevisionLedger` auto-repair)
     - `render_layer_snapshots` (Top `F.Cu` + Mirrored Bottom `B.Cu` SVG diagnostics)
     - `export_fastfab_bundle` (JLCPCB LCSC Basic/Extended BOM + rotated CPL + KiKit 2x2 V-Cut panel + `.kicad_jobset`)
     - `audit_evidence` (`evidence_guard` hash lock + `rsi_engine`)

---

## 2. Complete `ecad_edit_pcb` Action Reference

### KiCad `pcbnew` Mutation Actions (12)
| Action | Required `params` | Optional `params` | Stage |
|---|---|---|---|
| `create_board` | — | `width_mm`, `height_mm` | Stage 1 |
| `sync_from_schematic` | `sch_path` | `bypass_gate` (blocked if ERC/structural errors exist) | Stage 1 |
| `set_board_size` | `width_mm`, `height_mm` | `origin_x_mm`, `origin_y_mm` | Stage 1 |
| `set_copper_layers` | `count` (or `layers`: `2\|4\|6`) | — | Stage 1 |
| `set_design_rules` | `dfm_profile` | `min_trace_width_mm`, `min_clearance_mm`, `min_via_drill_mm` | Stage 1 |
| `place_footprint` | `ref`, `footprint_id`, `x_mm`, `y_mm` | `value`, `rotation_deg`, `layer` (`"F.Cu"\|"B.Cu"`) | Stage 2 |
| `move_rotate_footprint` | `ref` | `x_mm`, `y_mm`, `rotation_deg`, `layer` | Stage 2 |
| `check_courtyards` | — | — | Stage 2 |
| `add_zone` | `net_name`, `layer` | `edge_inset_mm`, `clearance_mm`, `min_thickness_mm`, `polygon` | Stage 3 |
| `fill_zones` | — | — | Stage 3 |
| `add_via` | `x_mm`, `y_mm` | `net_name`, `drill_mm`, `size_mm` | Stage 3/4 |
| `route_trace` | `x1_mm`, `y1_mm`, `x2_mm`, `y2_mm`, `layer` | `net_name`, `width_mm` | Stage 4 |

### Native ARC Rust Verification & Production Actions (6)
| Action | Description | Stage |
|---|---|---|
| `lint_board` | Executes all 14 S-expression AST + 2D OBB SAT rules (`LINT_001`–`LINT_014`) | Stages 1–5 |
| `evaluate_stage_gate` | Runs 5 deterministic validators + 35-board corpus empirical enforcement | Stage 5 |
| `auto_repair_board` | Bounded monotonic repair via `RevisionLedger` (zero worsening accepted) | Stage 2–5 |
| `render_layer_snapshots` | Generates Top `F.Cu` and Mirrored Bottom `B.Cu` diagnostic SVGs | Stage 5 |
| `export_fastfab_bundle` | Builds LCSC BOM, rotated CPL (`+180°`/`+270°`), `.kicad_jobset`, KiKit 2x2 V-Cut spec | Stage 5 |
| `audit_evidence` | Content-hash anti-stale & anti-fabrication audit (`EvidenceIntegrityAudit`) | Stage 5 |

---

## 3. Tauri IPC Commands (`src-tauri/src/pcb/mod.rs`)
- `arc_pcb_evaluate_and_orchestrate(project_name, raw_kicad_pcb, run_auto_repair)`
- `arc_pcb_lint_and_snapshot_raw_sexpr(project_name, raw_kicad_pcb)`
- `arc_pcb_get_board_info(pcb_path)`
- `arc_pcb_edit_and_verify(pcb_path, action, params)`

---

## 4. Honesty, Coordination & Anti-Fabrication Contract
- **Coordinated Control Split**: AI handles Stage 1–5 topology & architectural intent via `pico_switch_mode` / `pico_load_skill`; Rust (`src-tauri/src/pcb/`) + `pcbnew_worker.py` execute deterministic geometry, routing, DRC, and FastFab export.
- If `kicad-cli` or `pcbnew` is absent in the execution environment, validators report **`UNAVAILABLE_NOT_EXECUTED`** or **`INCONCLUSIVE`**, NEVER a synthetic `PASS`.
- Every `EvidenceIntegrityAudit` binds tool execution records to `compute_board_content_hash()` and verifies the locked `ImmutableValidatorConstitution` (`maxCourtyardOverlaps: 0`, `maxShortCircuits: 0`, `minTraceWidthMm: 0.127`, `minClearanceMm: 0.127`, `minAnnularRingMm: 0.125`, `allowAgentSelfCertification: false`).
