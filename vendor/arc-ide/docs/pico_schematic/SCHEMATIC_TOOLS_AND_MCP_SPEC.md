# SCHEMATIC TOOLS, 3-LEVEL PROGRESSIVE LOADING & HARNESS SPECIFICATION

## 1. 3-Level Progressive Tool-Loading Architecture
To preserve a **100% KV-cache hit rate** on the baseline system prompt while providing deep deterministic schematic capabilities, `PicoAgent` and `PicoStageManager` partition tools across three progressive levels:

### Level 1: Orchestrator Baseline (`PICO_MINIMAL_ORCHESTRATOR_TOOLS`)
Loaded by default in `orchestrator` mode:
- `ecad_check_dependencies`: Verify KiCad 9 CLI, bundled Python `pcbnew`, symbol/footprint libraries, and MCP server readiness.
- `ecad_open_project`: Open a `.kicad_pro`, `.kicad_sch`, `.kicad_pcb`, or workspace directory.
- `ecad_get_summary`: Leveled token-efficient summary (`summary` | `pins` | `full`) of schematic components, nets, and structural health.
- `pico_switch_mode`: Dynamically switch specialist mode between `"orchestrator"`, `"schematic"`, and `"pcb"`.
- `pico_load_skill`: Load stage-specific guidelines from `SKILL.md` and `docs/pico_schematic/STAGE_1..5.md`.

### Level 2: Schematic Domain Specialist (`SCHEMATIC_STAGE_TOOLS`)
Activated when `pico_switch_mode({ target_mode: "schematic" })` is invoked:
1. `ecad_create_schematic` *(Stage 1)*
2. `ecad_research_supporting_components` *(Stage 1 & Stage 2 — Architecture & Subsystem Passive Research + Gap Audit)*
3. `ecad_calculate_power_envelope` *(Stage 1)*
3. `ecad_size_schematic_blocks` *(Stage 1 & Stage 3 — Persona/Lifecycle Context + Content-Aware Red Dashed Block Sizing)*
4. `ecad_search_symbols` *(Stage 2)*
5. `ecad_get_symbol_info` *(Stage 2)*
6. `ecad_place_component` *(Stage 3)*
7. `ecad_edit_component` *(Stage 3)*
8. `ecad_connect_wire` *(Stage 3 & Stage 4)*
9. `ecad_verify_subcircuit_vectors` *(Stage 4 & Stage 5 — End-to-End Component Functional Vector Completeness)*
10. `ecad_run_erc` *(Stage 5)*
11. `ecad_lint_and_repair_schematic` *(Stage 5 — 14-Rule S-Expr Linter + Candidate-Verified Auto-Repair)*
12. `ecad_get_schematic_ast` *(Stage 3, 4, 5)*

### Level 3: Stage-Scoped Filtering (`getSchematicToolsForStage(stageId)`)
Returns only the exact subset of tools listed in `SCHEMATIC_STAGES[stageId].requiredTools` for focused single-stage execution.

---

## 2. Harness Module Architecture (`src/services/agents/specialists/pico/schematic/harness/`)
All harness modules obey the strict **$< 500$ lines per file** architectural rule and contain zero mocks:

| Module File | Responsibility | Key Exports |
|---|---|---|
| `sexpEngine.ts` | Lossless KiCad `.kicad_sch` S-expression tokenizer, AST parser, exact pin world-coordinate matrix solver, and Union-Find netlist builder. | `parseSexp`, `serializeSexp`, `extractSchematicGeometryAndNets`, `snapToSchematicGrid` |
| `companionResearchEngine.ts` | Deterministic architecture & subsystem supporting passive synthesizer + E12/derating solver + `.kicad_sch` gap/parameter auditor (`< 500` lines). | `researchSupportingComponents`, `roundToE12`, `derateVoltageV` |
| `blockSizingAndPowerEngine.ts` | Resolves Persona (`production_engineer` / `prototyping_engineer` / `hobbyist_student`) & Lifecycle (`final_mass_production` / `first_prototype_evt` / `verification_dvt`), selective `gpio_uart_tp` TestPoint policy, multi-mode power entry specs, and IC-bbox/pin-side red dashed block sizing. | `resolveEngineeringContextProfile`, `isProgrammableIoOrCommsPin`, `computeSchematicBlockLayout`, `calculatePowerEnvelopeSpec` |
| `kicadSchSExprLinter.ts` | Deterministic 14-rule `.kicad_sch` linter (`SCH_LINT_001`..`SCH_LINT_014`), KiCad 9 pin-contention matrix (`ERC-PIN-CONTENTION`), and Component Functional Vector verifier (`ERC-SUBCIRCUIT-VECTOR-INCOMPLETE`). | `lintKicadSchematicSExpr`, `verifySubcircuitVectors` |
| `autoRepairAndRsi.ts` | Candidate-verified `.kicad_sch` auto-repair engine (grid snap, duplicate/zero-length wire pruning, missing 3-way T-junction insertion, unused pin `no_connect` termination) and $< 120$ token diagnostic formatter. | `autoRepairSchematicSExpr`, `formatCompactSchematicDigest` |
| `schematicRegressionSuite.ts` | Self-contained 7-case adversarial & golden regression benchmark (`REG-F1`..`REG-F7`) validating every linter rule, auto-repair gate, disconnected Reset vector detection (`REG-F6`), and Persona/TP block sizing (`REG-F7`). | `runSchematicHarnessRegressionSuite` |
| `index.ts` | Barrel export exposing all harness types, engines, linters, repair operators, and regression suites. | `*` |

---

## 3. Tool Parameter & Return Contracts for New Harness Tools

### 3.1 `ecad_size_schematic_blocks`
- **Inputs**: `{ persona?, lifecycle?, unconnected_policy?, power_source_entry?, blocks: SchematicBlockSizingInput[] }`
- **Outputs**: Resolved `EngineeringContextProfile` (`unconnectedPolicy: "no_connect" | "gpio_uart_tp" | "test_point"`), `PowerSourceEntrySpec`, and `1.27mm`-snapped `SizedSchematicBlock[]` with guaranteed $\ge 20.32\text{ mm}$ corridors.

### 3.2 `ecad_verify_subcircuit_vectors`
- **Inputs**: `{ sch_path: string }`
- **Outputs**: `SubcircuitVectorAuditResult` listing verified functional vectors (`SW*` reset switches, `U*.NRST`, `Y*` crystals, `LED*`s) and any `ERC-SUBCIRCUIT-VECTOR-INCOMPLETE` / `SCH_LINT_014` violations.

### 3.3 `ecad_lint_and_repair_schematic`
- **Inputs**: `{ sch_path: string, auto_repair?: boolean, unconnected_policy?: "no_connect" | "gpio_uart_tp" | "test_point" }`
- **Outputs**: `SchematicLintReport` (`errorCount`, `warningCount`, `overallScore`, `violations`, `compactDigest`) plus `AutoRepairCandidateResult` when `auto_repair: true`.

### 3.4 `ecad_research_supporting_components`
- **Inputs**: `{ architectures?: string[], subsystems?: string[], interfaces?: string[], requirements?: string, sch_path?: string, vcc_v?: number, vin_v?: number, vout_v?: number, vref_v?: number, vin_max_v?: number, i_load_a?: number, i2c_speed_khz?: number, bus_capacitance_pf?: number, crystal_cl_pf?: number, debounce_ms?: number, led_vf_v?: number, led_if_ma?: number }`
- **Outputs**: `ComponentResearchReport` (`resolvedArchitectures`, `resolvedSubsystems`, `totalSupportingParts`, `recommendations`, `missingFromSchematic`, `parameterUpdates`, `warnings`, `summary`).
