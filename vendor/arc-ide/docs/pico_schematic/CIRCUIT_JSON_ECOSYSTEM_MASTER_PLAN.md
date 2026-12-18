# Master Architectural & Implementation Specification: Circuit JSON Ecosystem
## High-Standard, Unified Multi-Sheet, Token-Efficient Circuit Architecture for Arc IDE

> **Document Type**: System Architecture, Schema Contract & Implementation Roadmap  
> **Status**: Approved for Implementation  
> **Target Audience**: Core Engineering Agent / Systems Integrator  
> **Repository**: `arc-ide` (`https://github.com/Jagadishpediredla/ard-ide.git`)  
> **File Location**: `docs/pico_schematic/CIRCUIT_JSON_ECOSYSTEM_MASTER_PLAN.md`  

---

## 1. Executive Summary & Philosophy

In the previous architecture, AI agents interacted with KiCad schematics through 15+ specialized, stateful ECAD tools (`ecad_place_component`, `ecad_connect_wire`, `ecad_edit_component`, `ecad_build_schematic_block`, `ecad_plan_hierarchical_sheets`, etc.). This caused massive tool inventory bloat, high token consumption, cognitive overhead, and error-prone coordinate tracking.

This specification establishes the **Circuit JSON Ecosystem**:
1. **Single Source of Truth (`.circuit.json`)**: All schematic designs—both single-sheet and multi-sheet systems—are expressed as a human-readable, strict, ultra-compact JSON document located in `others/circuit/<ProjectName>.circuit.json`.
2. **Universal Filesystem Tooling**: The agent uses standard, battle-tested filesystem tools (`read_file`, `edit_file`, `write_file`, `run_script`). Zero custom ECAD mutation tools.
3. **Automated Bidirectional Compilation & Synchronization**:
   - **JSON $\to$ KiCad**: Native Rust compiler parses `.circuit.json`, calculates 1.27 mm grid placement and orthogonal Manhattan A* routing, generates KiCad 9.0 `.kicad_sch` files (and sub-sheets), and triggers `kicad-cli sch erc`.
   - **KiCad $\to$ JSON**: Native Rust decompiler reads external `.kicad_sch` edits and updates `.circuit.json` without data loss.
4. **Pre-Compile Linter Hook**: A non-blocking hook validates syntax, schema contracts, symbol disk libraries, and multi-sheet port parity on file save before KiCad is touched.

---

## 2. High-Level System Architecture

```mermaid
flowchart TD
    subgraph AgentWorkspace["AI Agent Runtime (Universal Tooling)"]
        WF["write_file<br>(Initial synthesis)"]
        RF["read_file<br>(Targeted line/block inspection)"]
        EF["edit_file<br>(Atomic search-and-replace)"]
        RS["run_script<br>(JSON query & batch scripts)"]
    end

    subgraph IntermediateDoc["Single Source of Truth Document"]
        CJ["others/circuit/<Project>.circuit.json<br>(Strict arc-circuit-v2 Specification)"]
    end

    subgraph NativeCore["Arc IDE Native Core (Rust Tauri Engine)"]
        FSW["1. Bidirectional File Watcher & Debouncer<br>(Prevents Ping-Pong Loops via Content Hashes)"]
        LH["2. Pre-Compile Circuit Linter Hook<br>(Syntax, Schema, Disk Symbol & Pin Checks)"]
        HP["3. Multi-Sheet Hierarchy & Port Parity Engine<br>(Matches Sheet Ports to Hierarchical Labels)"]
        RC["4. Rust AST Grid & A* Routing Compiler<br>(Translates JSON into KiCad 9 S-Expressions)"]
        RD["5. Rust S-Expression Decompiler<br>(Translates KiCad 9 S-Expressions into JSON)"]
        ERC["6. Official kicad-cli sch erc Verification Gate<br>(Automated Zero-Error Gate)"]
    end

    subgraph KiCadFilesystem["Official KiCad 9.0 Output (Live-Synced)"]
        PRO["<Project>.kicad_pro"]
        ROOT["<Project>.kicad_sch (Root Master Sheet)"]
        S1["PowerSupply.kicad_sch (Sub-Sheet 1)"]
        S2["MCU_Core.kicad_sch (Sub-Sheet 2)"]
        S3["InverterBridge.kicad_sch (Sub-Sheet 3)"]
    end

    WF -->|Creates| CJ
    RF <-->|Inspects| CJ
    EF -->|Mutates| CJ
    RS <-->|Filters| CJ

    CJ -->|On Save Event| FSW
    FSW --> LH
    LH -->|Validation Pass| HP
    HP -->|Parity Pass| RC
    RC -->|Generates / Updates| KiCadFilesystem
    RC -->|Executes| ERC
    ERC -->|Feedback to Context| AgentWorkspace

    KiCadFilesystem -.->|External GUI Edits| FSW
    FSW -.->|Decompile Request| RD
    RD -.->|Updates| CJ
```

---

## 3. Strict Circuit JSON Specification (`arc-circuit-v2`)

The document must strictly adhere to the `arc-circuit-v2` JSON schema.

### 3.1 Single-Sheet vs. Multi-Sheet Schema Hierarchy

* **Single-Sheet Project**: The root contains `blocks: [...]`.
* **Multi-Sheet Project**: The root contains `sheets: [...]`, where each sheet contains its own `blocks: [...]` and interface `ports: [...]`. All sheets are unified in this one JSON file.

### 3.2 Full Multi-Sheet Reference Document

```json
{
  "$schema": "arc-circuit-v2",
  "project": "Pass5_Master_Station",
  "title": "Industrial Master Station Controller",
  "paper": "A3",
  
  "sheets": [
    {
      "sheet_id": "power_subsystem",
      "filename": "PowerSupply.kicad_sch",
      "title": "Sheet 1: Power Regulation & Battery Backup",
      "paper": "A3",
      "ports": [
        { "name": "+3V3_OUT", "type": "output" },
        { "name": "+5V_OUT", "type": "output" },
        { "name": "GND", "type": "passive" },
        { "name": "FAULT_ALERT", "type": "output" }
      ],
      "blocks": [
        {
          "id": "PWR_BUCK",
          "title": "Block 1: 24V to 5V Step-Down Buck",
          "row": 1,
          "power_flags": ["+24V", "GND"],
          "components": [
            {
              "ref": "J1",
              "lib": "Connector:Conn_01x02_Pin",
              "val": "24V_IN",
              "role": "input",
              "pins": { "1": "+24V", "2": "GND" }
            },
            {
              "ref": "U1",
              "lib": "Regulator_Linear:AP2112K-3.3",
              "val": "AP2112K-3.3",
              "fp": "Package_TO_SOT_SMD:SOT-23-5",
              "role": "main_ic",
              "pins": { "1": "+5V", "2": "GND", "3": "+5V", "4": "NC", "5": "+3V3_OUT" }
            },
            {
              "ref": "C1",
              "lib": "Device:C",
              "val": "10uF",
              "role": "shunt",
              "pins": { "1": "+3V3_OUT", "2": "GND" }
            }
          ],
          "notes": ["Input transient voltage suppressor recommended on J1"]
        }
      ]
    },
    {
      "sheet_id": "mcu_core",
      "filename": "MCU_Core.kicad_sch",
      "title": "Sheet 2: STM32F405 Microcontroller Core",
      "paper": "A3",
      "ports": [
        { "name": "+3V3_IN", "type": "input" },
        { "name": "GND", "type": "passive" },
        { "name": "FAULT_ALERT", "type": "input" }
      ],
      "blocks": [
        {
          "id": "MCU",
          "title": "Block 2: STM32F405 Core Processing",
          "row": 2,
          "components": [
            {
              "ref": "U2",
              "lib": "MCU_ST_STM32F4:STM32F405RGT6",
              "val": "STM32F405RGT6",
              "fp": "Package_QFP:LQFP-64_10x10mm_P0.5mm",
              "role": "main_ic",
              "pins": {
                "1": "+3V3_IN",
                "12": "GND",
                "14": "MCU_NRST",
                "31": "GND",
                "32": "+3V3_IN",
                "63": "GND",
                "64": "+3V3_IN"
              }
            },
            {
              "ref": "C2",
              "lib": "Device:C",
              "val": "100nF",
              "role": "shunt",
              "pins": { "1": "+3V3_IN", "2": "GND" }
            }
          ]
        }
      ]
    }
  ],

  "inter_sheet_connections": [
    { "from": "power_subsystem.+3V3_OUT", "to": "mcu_core.+3V3_IN" },
    { "from": "power_subsystem.GND", "to": "mcu_core.GND" },
    { "from": "power_subsystem.FAULT_ALERT", "to": "mcu_core.FAULT_ALERT" }
  ]
}
```

---

## 4. Parameter Specification: Required, Optional, and Metadata

### 4.1 Component Parameters (`components[]`)

| Property | Status | Type | Allowed Values & Constraints | Description |
| :--- | :--- | :--- | :--- | :--- |
| **`ref`** | **REQUIRED** | `string` | Regex: `^[A-Z]{1,3}[0-9]+$` (e.g. `U1`, `R12`, `C103`) | Unique component reference designator. Must be unique across the entire project. |
| **`lib`** | **REQUIRED** | `string` | Regex: `^[a-zA-Z0-9_-]+:[a-zA-Z0-9_+.-]+$` | Exact official KiCad library identifier (e.g. `Device:R`, `Regulator_Linear:AP2112K-3.3`). Verified against disk. |
| **`pins`** | **REQUIRED** | `object` | Key: Pin Number (`"1"`, `"2"`, `"A1"`), Value: Net Name (`"+5V"`, `"GND"`, `"NC"`) | Pin-to-Net connectivity mapping. Assign `"NC"` for explicit No-Connect flags. |
| `val` | *OPTIONAL* | `string` | Free-form string (e.g. `"10k"`, `"100nF 50V"`, `"STM32F405"`) | Displayed component value. Defaults to symbol name if omitted. |
| `fp` | *OPTIONAL* | `string` | KiCad Footprint ID (`"Package_TO_SOT_SMD:SOT-23-5"`) | Footprint assignment. Defaults to official symbol default footprint if omitted. |
| `role` | *OPTIONAL* | `enum` | `"main_ic"` \| `"input"` \| `"input_series"` \| `"shunt"` \| `"pullup"` \| `"pulldown"` \| `"series"` \| `"output"` \| `"testpoint"` \| `"led_indicator"` | **Semantic Placement Hint**: Informs the auto-placer of part clustering and orientation. |
| `angle` | *OPTIONAL* | `number` | `0` \| `90` \| `180` \| `270` | Symbol rotation angle in degrees. Defaults to 0° (ICs) or 90° (vertical passives). |
| `at_mm` | *OPTIONAL* | `[x, y]` | Coordinates `[f64, f64]` in millimeters | **Manual Position Override**: Snapped to 1.27 mm grid. If omitted, the Rust engine auto-places. |
| `unit` | *OPTIONAL* | `number` | Positive integer $\ge 1$ | Sub-unit for multi-unit symbols (e.g. dual op-amps, logic gates). |

---

### 4.2 Functional Block Parameters (`blocks[]`)

| Property | Status | Type | Constraints | Description |
| :--- | :--- | :--- | :--- | :--- |
| **`id`** | **REQUIRED** | `string` | Regex: `^[A-Z0-9_]{2,12}$` (e.g. `PWR`, `MCU`, `GATE_DRV`) | Unique short functional block identifier. |
| **`title`** | **REQUIRED** | `string` | 1–60 characters | Human-readable title displayed in bold at the top of the block's red dashed bounding frame. |
| `row` | *OPTIONAL* | `enum` | `1` \| `2` \| `3` | **Topological Placement Row**:<br>• `1` = Top: Power entry, buck/boost regulators, battery management.<br>• `2` = Center: MCU core, clocks, reset networks, memory.<br>• `3` = Bottom: Actuators, fieldbuses, drivers, connectors. |
| `bounds` | *OPTIONAL* | `[x1, y1, x2, y2]` | Bounding box coordinates in mm | Explicit bounding box override. Auto-calculated by Rust placer if omitted. |
| `power_flags` | *OPTIONAL* | `string[]` | e.g. `["+48V", "GND"]` | Power nets requiring explicit `power:PWR_FLAG` drivers to satisfy KiCad ERC. |
| `notes` | *OPTIONAL* | `string[]` | Array of text strings | Engineering notes rendered as legible text inside the block frame. |

---

### 4.3 Multi-Sheet Parameters (`sheets[]`)

| Property | Status | Type | Constraints | Description |
| :--- | :--- | :--- | :--- | :--- |
| **`sheet_id`** | **REQUIRED** | `string` | Snake_case string (`"power_subsystem"`) | Machine identifier for the sheet. |
| **`filename`** | **REQUIRED** | `string` | Must end in `.kicad_sch` | Output file name on disk. |
| **`title`** | **REQUIRED** | `string` | 1–80 characters | Sheet title rendered in the KiCad title block. |
| `paper` | *OPTIONAL* | `enum` | `"A4"` \| `"A3"` \| `"A2"` \| `"A1"` \| `"A0"` | Page size for this specific sheet. Defaults to root document `paper`. |
| `ports` | *OPTIONAL* | `object[]` | `[{ "name": string, "type": "input" | "output" | "bidirectional" | "passive" }]` | External hierarchical sheet pins exposed on the parent sheet. |

---

## 5. The Pre-Compile Circuit Linter Hook

Whenever `others/circuit/<Project>.circuit.json` is modified via `write_file` or `edit_file`, the **Arc IDE Circuit Linter Hook** executes before compilation.

```mermaid
sequenceDiagram
    autonumber
    actor Agent as AI Agent (edit_file / write_file)
    participant Hook as Pre-Compile Linter Hook
    participant Disk as Local KiCad Library (.kicad_sym)
    participant Rust as Native Rust Compiler
    participant ERC as kicad-cli sch erc

    Agent->>Hook: File modified (.circuit.json)
    Hook->>Hook: 1. Validate JSON syntax (braces, quotes, commas)
    Hook->>Hook: 2. Validate strict arc-circuit-v2 schema
    Hook->>Disk: 3. Verify symbol lib_ids exist & check pin bounds
    Hook->>Hook: 4. Check for duplicate reference designators
    Hook->>Hook: 5. Verify multi-sheet port-to-label parity
    
    alt Linter Error Detected
        Hook-->>Agent: Immediate Structured LINT_ERROR with exact remediation hint
    else All Lints Pass Cleanly
        Hook->>Rust: Compile .circuit.json -> .kicad_sch
        Rust->>ERC: Execute official kicad-cli sch erc
        ERC-->>Agent: Compilation Complete (0 Errors, In-Sync)
    end
```

### 5.1 Linter Validation Rules

1. **Rule LINT_CJ_001 (Syntax Integrity)**:
   - Validates JSON parseability, trailing comma absence, and string escaping.
2. **Rule LINT_CJ_002 (Schema Compliance)**:
   - Enforces required fields (`project`, `blocks`, `ref`, `lib`, `pins`).
3. **Rule LINT_CJ_003 (Disk Symbol Verification)**:
   - Opens local `.kicad_sym` file from disk. Rejects unknown symbols with a list of closest suggestions.
4. **Rule LINT_CJ_004 (Pin Number & Count Bounds)**:
   - Verifies every pin in `pins` exists on that symbol. If an agent assigns Pin 6 on a 5-pin SOT-23 part, it fails immediately.
5. **Rule LINT_CJ_005 (Designator Uniqueness)**:
   - Guarantees zero duplicate references (e.g. prevents two components named `R1`).
6. **Rule LINT_CJ_006 (Multi-Sheet Parity)**:
   - For every port declared in `sheets[].ports`, verifies an identical `hierarchical_label` exists in that sheet's blocks.
7. **Rule LINT_CJ_007 (Power Flag Integrity)**:
   - Ensures `power_flags` are assigned only to externally driven rails (`+24V`, `VBUS`, `GND`) and never to active regulator outputs (`VOUT`).

### 5.2 Structured Linter Error Response (Example)

When a validation fails, the agent receives an immediate, actionable diagnostic:

```json
{
  "status": "LINT_REJECTED",
  "file": "others/circuit/Pass5_Master_Station.circuit.json",
  "rule_id": "LINT_CJ_004",
  "component": "U1",
  "error": "Symbol 'Regulator_Linear:AP2112K-3.3' has only 5 pins, but component 'U1' defined pin '6'.",
  "valid_pins": [
    { "num": "1", "name": "VIN", "type": "power_in" },
    { "num": "2", "name": "GND", "type": "power_in" },
    { "num": "3", "name": "EN", "type": "input" },
    { "num": "4", "name": "NC", "type": "no_connect" },
    { "num": "5", "name": "VOUT", "type": "power_out" }
  ],
  "remediation": "Use edit_file to remove pin '6' or re-map it to pin '5' (VOUT)."
}
```

---

## 6. How the Agent Operates Using Filesystem Tools

The agent uses **standard filesystem tools** with zero custom mutation APIs:

### 6.1 Initial Creation (`write_file`)
The agent synthesizes the entire architecture and writes `others/circuit/<Project>.circuit.json` in one single call.

### 6.2 Targeted Subsystem Inspection (`read_file`)
To inspect only the MCU block or Power block without burning tokens:
```json
{
  "Path": "C:/Users/.../others/circuit/Pass5.circuit.json",
  "StartLine": 45,
  "EndLine": 85
}
```

### 6.3 Surgical Component Modification (`edit_file`)
To change a resistor value from 1k to 10k:
```json
{
  "Path": "C:/Users/.../others/circuit/Pass5.circuit.json",
  "Target": "        {\n          \"ref\": \"R1\",\n          \"val\": \"1k\",\n          \"pins\": { \"1\": \"+3V3\", \"2\": \"MCU_NRST\" }\n        }",
  "Replacement": "        {\n          \"ref\": \"R1\",\n          \"val\": \"10k\",\n          \"pins\": { \"1\": \"+3V3\", \"2\": \"MCU_NRST\" }\n        }"
}
```

### 6.4 Appending a Component to a Block (`edit_file`)
To add a capacitor `C3` into `PWR_BUCK`, target the previous component and insert below:
```json
{
  "Path": "C:/Users/.../others/circuit/Pass5.circuit.json",
  "Target": "            {\n              \"ref\": \"C1\",\n              \"lib\": \"Device:C\",\n              \"val\": \"10uF\",\n              \"role\": \"shunt\",\n              \"pins\": { \"1\": \"+3V3_OUT\", \"2\": \"GND\" }\n            }",
  "Replacement": "            {\n              \"ref\": \"C1\",\n              \"lib\": \"Device:C\",\n              \"val\": \"10uF\",\n              \"role\": \"shunt\",\n              \"pins\": { \"1\": \"+3V3_OUT\", \"2\": \"GND\" }\n            },\n            {\n              \"ref\": \"C3\",\n              \"lib\": \"Device:C\",\n              \"val\": \"100nF\",\n              \"role\": \"shunt\",\n              \"pins\": { \"1\": \"+3V3_OUT\", \"2\": \"GND\" }\n            }"
}
```

### 6.5 Adding a Whole Sub-Sheet (`edit_file`)
To append Sheet 3 (`MotorDriver.kicad_sch`), target the closing bracket of `sheets` and insert the new sheet definition.

---

## 7. Native Rust Backend Architecture & Implementation Guide

For the downstream engineering agent implementing the native backend, here is the exact Rust module structure to construct under `src-tauri/src/ecad/circuit_json/`:

```
src-tauri/src/ecad/circuit_json/
├── mod.rs                       <-- Module registration and Tauri command dispatchers
├── schema.rs                    <-- Serde Data Structs matching arc-circuit-v2 specification
├── linter.rs                    <-- The Pre-Compile Linter Hook (Rules LINT_CJ_001..007)
├── compiler.rs                  <-- JSON -> KiCad 9 S-Expression compiler (Multi-sheet aware)
├── decompiler.rs                <-- KiCad 9 S-Expression -> JSON decompiler (Reverse sync)
└── watcher.rs                   <-- Notify-based debounce file watcher with SHA-256 hash checking
```

### 7.1 Prevention of Ping-Pong Synchronization Loops
To prevent infinite update loops (`JSON -> KiCad -> JSON -> KiCad`):
* `watcher.rs` maintains an in-memory SHA-256 hash table of the last emitted file states:
  * `last_json_hash: [u8; 32]`
  * `last_sch_hash: HashMap<PathBuf, [u8; 32]>`
* When `compiler.rs` writes a `.kicad_sch` file, it records the new hash in `last_sch_hash`.
* When the file watcher detects a `.kicad_sch` modification, it hashes the file. If `current_hash == last_sch_hash`, it ignores the event, preventing reverse-sync loops.

---

## 8. Tool Deprecation & Roster Finalization

### Deprecated Tools (Remove from Pico Stage Definitions):
1. `ecad_place_component` (Deprecate)
2. `ecad_connect_wire` (Deprecate)
3. `ecad_edit_component` (Deprecate)
4. `ecad_build_schematic_block` (Deprecate)
5. `ecad_plan_hierarchical_sheets` (Deprecate)
6. `ecad_plan_schematic_sheet` (Deprecate)
7. `ecad_edit_schematic_sexpr` (Deprecate)
8. `ecad_size_schematic_blocks` (Deprecate)
9. `ecad_verify_subcircuit_vectors` (Deprecate)
10. `ecad_optimize_schematic_labels` (Deprecate)

### Retained Production Tool Roster (Clean & Robust):
1. **`read_file`**: Inspect JSON line ranges and blocks.
2. **`edit_file`**: Atomic surgical edits and component insertion.
3. **`write_file`**: Initial document creation.
4. **`run_script`**: JSON querying, batch verification, and net filtering.
5. **`ecad_lookup_library`**: Official KiCad symbol & footprint discovery.
6. **`ecad_run_erc`**: Official KiCad 9.0 CLI electrical rule checking gate.
7. **`ecad_snip_view`**: Hardware-accelerated SVG visual inspection.

---

## 9. Downstream Implementation Checklist

- [ ] **Step 1: Schema Registration**: Create `src-tauri/src/ecad/circuit_json/schema.rs` with Serde structs.
- [ ] **Step 2: Linter Hook**: Implement `linter.rs` checking local disk `.kicad_sym` libraries.
- [ ] **Step 3: Multi-Sheet Compiler**: Extend `compiler.rs` to generate both root `.kicad_sch` with hierarchical sheet symbols and child sub-sheets.
- [ ] **Step 4: Watcher Integration**: Wire `watcher.rs` into Tauri app startup (`lib.rs`).
- [ ] **Step 5: System Prompt Freeze**: Update `pico_schematic_prompt.md` with the `arc-circuit-v2` JSON specification and few-shot `edit_file` examples.
- [ ] **Step 6: Deprecate Legacy Tools**: Remove obsolete tools from `schematicStages.ts` and `localToolDefinitions.ts`.
- [ ] **Step 7: Verification**: Test end-to-end on Pass 4 (Motor Inverter) and Pass 5 (Master Station Multi-Sheet).
