# MASTER CLOUD AGENT HANDOFF: PICO SCHEMATIC DESIGN SUBSYSTEM & 3-LEVEL TOOL ARCHITECTURE

> **Target Audience**: Cloud VM Autonomous Agent / Integration Engineer (Schematic Specialist)  
> **Repository**: `arc-ide` (`https://github.com/Jagadishpediredla/ard-ide.git`)  
> **Branch**: `master` (Local workstation is authoritative source of truth)  
> **Last Updated**: 2026-11-16  

---

## 1. Executive Summary & Architecture Philosophy

The Pico Specialist Agent (`PicoAgent`) operates with a decoupled, dual-subsystem architecture separating **Schematic Design** and **PCB Design**. 

Both subsystems implement the identical **3-Level Progressive Tool-Loading Hierarchy**:
1. **100% KV Cache Preservation**: The main system prompt (`pico_prompt.md`) is lean and loads only minimal Level-1 orchestrator tools.
2. **Domain Isolation**: Schematic tools, stages, linters, and verification systems are completely separated from PCB layout code to allow autonomous cloud agents to develop and test each subsystem in parallel.
3. **Stage-Driven Quality Enforcement**: Schematic synthesis progresses through 5 deterministic stages. Each stage activates specialized Level-3 linters, electrical checks, and strict quality gates (including the KiCad CLI ERC hard gate).

---

## 2. Directory Structure & Asset Map

```
c:/work/arc-ide/
├── docs/
│   ├── pico_pcb/                                     <-- PCB Inner Specs & Handoff
│   │   └── PCB_HARNESS_INTEGRATION_HANDOFF.md
│   │
│   └── pico_schematic/                               <-- SCHEMATIC INNER SPECS & HANDOFF
│       ├── SCHEMATIC_HARNESS_INTEGRATION_HANDOFF.md  <-- (This Document) Master Integration Blueprint
│       ├── SCHEMATIC_TOOLS_AND_MCP_SPEC.md           <-- Tool Schemas, Rust IPC & AST S-Expr Engine
│       ├── STAGE_1_SPECS_ARCHITECTURE.md             <-- Stage 1: Power Envelope & Partitioning
│       ├── STAGE_2_SYMBOL_PART_SELECTION.md          <-- Stage 2: Symbol Search & Pinout Resolution
│       ├── STAGE_3_PLACEMENT_LAYOUT.md               <-- Stage 3: Grid Snapping & Corridor Layout
│       ├── STAGE_4_WIRING_CONNECTIVITY.md            <-- Stage 4: Net Labels, Buses & Decoupling
│       └── STAGE_5_VERIFICATION_ERC_GATE.md          <-- Stage 5: KiCad CLI ERC Zero-Error Gate
│
├── src/services/agents/specialists/
│   ├── PicoAgent.ts                                  <-- Orchestrator Agent Class & Mode Switcher
│   ├── picoTools.ts                                  <-- Consolidated Dispatcher & Backward-Compat
│   ├── prompts/
│   │   └── pico_prompt.md                            <-- Lean Orchestrator System Prompt
│   │
│   └── pico/
│       ├── picoStageManager.ts                       <-- Mode & Stage Transition Engine
│       │
│       ├── schematic/                                <-- SCHEMATIC SUBSYSTEM CODEBASE
│       │   ├── schematicTools.ts                     <-- Level-2 & Level-3 Schematic Tools
│       │   ├── schematicStages.ts                    <-- Stage Enums, Linters, Rules & Gates
│       │   └── SKILL.md                              <-- High-Level Schematic Procedure Manual
│       │
│       └── pcb/                                      <-- PCB SUBSYSTEM CODEBASE (Decoupled)
│           ├── pcbTools.ts
│           ├── pcbStages.ts
│           └── SKILL.md
│
├── src-tauri/src/ecad/                               <-- RUST NATIVE BACKEND & MCP ENGINE
│   ├── sch_ast.rs                                    <-- Native .kicad_sch S-Expression AST Parser & Modifier
│   ├── companion_families.rs                         <-- Parametric Passive Rules (E12, Derating, MCU/Bus Specs)
│   ├── companion_research.rs                         <-- Native Architecture Discovery & Schematic Gap Auditor
│   ├── erc.rs                                        <-- Native kicad-cli sch erc Invocation & JSON Parser
│   ├── symbol_search.rs                              <-- Local KiCad .kicad_sym Library Search Engine
│   └── render.rs                                     <-- Native kicad-cli sch export svg Pipeline
│
└── src/components/ecad/                              <-- UI VIEWERS & INTERACTIVE CANVASES
    ├── SchematicViewer.tsx                           <-- Hardware-accelerated KiCad Schematic SVG Canvas
    └── svgCanvasUtils.ts                             <-- SVG Vector Geometry & Pin-to-Net Mapping
```

---

## 3. The 3-Level Tool Loading & MCP Architecture

### Level 1: Orchestrator Minimal Tools (Baseline)
Loaded by default when `PicoAgent` initializes. Exposes only 5 high-level tools:
- `ecad_open_project`: Resolves `.kicad_pro`, `.kicad_sch`, `.kicad_pcb` paths and loads project context.
- `ecad_check_dependencies`: Verifies `kicad-cli`, symbol libraries, and footprints.
- `ecad_get_summary`: Retrieves component count, net count, power rails, and sheet hierarchy.
- `pico_switch_mode`: Switches agent operational focus (`"schematic"` or `"pcb"`).
- `pico_load_skill`: Dynamically injects high-level skill manual and stage documentation into agent context.

### Level 2: Schematic Domain Specialist Tools
Activated immediately when agent executes `pico_switch_mode(mode: "schematic")`:
- `ecad_create_schematic`: Initializes `.kicad_pro` and root `.kicad_sch` with standard title block.
- `ecad_research_supporting_components`: Researches required decoupling, debounce, reset/boot, crystal load, bus pull-up/level-shift, and protection passives by MCU architecture and subsystem, or audits an existing `.kicad_sch` for gaps.
- `ecad_calculate_power_envelope`: Calculates 200% load transient power sizing, saturation margins, and bulk decoupling capacitance.
- `ecad_search_symbols`: Searches official KiCad 9 `.kicad_sym` library symbols (Zero-invention guarantee).
- `ecad_get_symbol_info`: Inspects pin numbers, names, electrical types (input, output, power_in, passive), and default footprints.
- `ecad_place_component`: Places symbol on 1.27mm / 2.54mm grid with reference designator and value.
- `ecad_edit_component`: Updates reference, value, footprint, or unit on placed symbols.
- `ecad_connect_wire`: Routes orthogonal wire segments or attaches hierarchical / global net labels.
- `ecad_run_erc`: Runs official `kicad-cli sch erc` with structured JSON diagnostic parsing.
- `ecad_get_schematic_ast`: Reads AST structure of the schematic sheet.
- `ecad_visualize`: Re-renders schematic sheet to SVG and updates active canvas.
- `snip_ui`: Visual viewport inspection tool for verifying visual clarity and label placement.

### Level 3: Stage-Specific Rules, Linters & Hard Quality Gates
Activated progressively based on current schematic stage index:

| Stage | Name | Key Actions | Required Linters & Checks | Transition Quality Gate |
|---|---|---|---|---|
| **1** | Architecture & Power Envelope | `ecad_create_schematic`, `ecad_calculate_power_envelope` | `power_envelope_linter`, `partition_boundary_verifier` | Valid `.kicad_sch` created; power rails documented with $I_{peak}$ & $dI/dt$; functional blocks partitioned |
| **2** | Symbol & Part Selection | `ecad_search_symbols`, `ecad_get_symbol_info` | `zero_invention_linter`, `footprint_assignment_verifier` | 100% of symbols resolved to real KiCad libraries; real `.pretty` footprints assigned |
| **3** | Placement & Floorplan | `ecad_place_component`, `ecad_edit_component` | `grid_alignment_linter` (1.27mm), `corridor_clearance_linter` ($\ge 20.32\text{ mm}$) | Zero off-grid pins; $\ge 20.32\text{ mm}$ spacing between functional blocks; signal flow L-to-R |
| **4** | Wiring & Connectivity | `ecad_connect_wire`, `ecad_edit_component` | `single_pin_net_linter`, `power_pin_connection_verifier` | 0 floating inputs; 0 unlabelled global nets; decoupling capacitors placed on supply pins |
| **5** | Verification & ERC Gate | `ecad_run_erc`, `ecad_visualize` | `kicad_erc_hard_gate`, `netlist_parity_verifier` | **0 ERC errors; 0 unconnected pins; 100% netlist export verified** |

---

## 4. How Schematic S-Expression AST Interacts with Rust Backend

The Schematic Subsystem modifies `.kicad_sch` directly via native Rust AST manipulation:

```
[Agent Tool Call: ecad_place_component / ecad_connect_wire]
       |
       v
src/services/agents/specialists/pico/schematic/schematicTools.ts
       |  (Tauri IPC: "ecad_modify_schematic")
       v
src-tauri/src/ecad/sch_ast.rs
       |  (In-memory S-Expression AST manipulation)
       v
Target File: <project_root>/<sheet_name>.kicad_sch
       |
       v
kicad-cli sch export svg / erc
       |
       v
[Render updated SVG & return structured diagnostics to Agent]
```

---

## 5. Cloud Harness Integration Protocol

If you are developing an external harness, evaluation suite, or autonomous agent in the cloud VM:

1. **Do Not Touch Frontend UI Components**:
   - `SchematicViewer.tsx` and `svgCanvasUtils.ts` are authoritatively managed by the local developer workstation. Never overwrite or reformat these files.
2. **Mounting Cloud Harness Engines**:
   - Add new automated harness runners or test suites under `src/services/agents/specialists/pico/schematic/harness/` or as separate CLI scripts.
   - Reference the stage interfaces defined in `schematicStages.ts`.
3. **Adding New Schematic Tools**:
   - Register new tool definitions inside `src/services/agents/specialists/pico/schematic/schematicTools.ts`.
   - Re-export them in `src/services/agents/specialists/picoTools.ts` for backward compatibility.
4. **Populating Stage Specifications**:
   - Stage spec files in `docs/pico_schematic/` (`STAGE_1_...md` to `STAGE_5_...md`) are placeholders for your cloud harness rules. Populate them with your benchmark criteria.
5. **Git Synchronization Routine**:
   - Always commit locally first: `git commit -am "feat(schematic-harness): your message"`
   - Rebase on remote master: `git pull --rebase origin master`
   - Push cleanly: `git push origin master`
