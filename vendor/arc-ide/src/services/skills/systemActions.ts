export interface SystemActionDef {
    id: string;
    label: string;
    command: string;
    category: string;
    desc: string;
    icon: string;
    color: string;
    directives: string;
}

export const SYSTEM_ACTIONS: SystemActionDef[] = [
    {
        id: '/plan',
        label: 'Plan',
        command: '/plan',
        category: 'Directive',
        desc: 'Decompile requirements into task.md, execute step-by-step & gate completion',
        icon: 'psychology_alt',
        color: '#fbbf24',
        directives: `Structured task decomposition, task.md lifecycle management, and verified completion gating:

1. Requirements Extraction & Step Decomposition:
- Ingest 100% of user explicit requirements, hardware constraints (MCU, flash, SRAM, peripherals), and architectural goals.
- Cross-reference and synchronize with living project specifications ('specs/system_spec.md', 'specs/software_spec.md', 'specs/hardware_desc.md').
- Deconstruct the objective into ordered, atomic, and deterministic execution steps.
- Formulate concrete acceptance criteria and rollback points for each step before touching code.

2. Session Task Tracker (task.md):
- Create 'task.md' once under the session artifact directory with initial sections:
    ## In Progress: active working step (prefix with '- [/]')
    ## Pending: upcoming steps (prefix with '- [ ]')
    ## Completed: verified steps (prefix with '- [x]')
- UPDATES MANDATE: ALWAYS call 'read_file' on 'task.md' first, then apply targeted status changes using 'edit_file'. NEVER blind overwrite with 'write_file' to avoid duplicate files or data loss.

3. Continuous Step-by-Step Implementation Loop:
- Read 'task.md' via 'read_file', then use 'edit_file' to move exactly one step to '## In Progress' ('- [/]') before modifying files or running commands.
- Apply targeted code changes, hardware peripheral configurations, or driver routines using 'edit_file'.
- Verify the step immediately (compile check, lint, unit test, or hardware probe trace).
- Read 'task.md' and use 'edit_file' to move the step to '## Completed' ('- [x]'), advancing the next step to 'in_progress'.

4. Double-Verification & Task Mode Exit Gate:
- ABSOLUTE MANDATE: Never exit task mode or deliver a final response while any step remains in '## Pending' or '## In Progress'.
- Cross-reference all implemented artifacts against the original user prompt to guarantee zero missed requirements.
- The system automatically monitors 'task.md' on every turn and injects '- **Task Plan Status**: X/Y completed' directly into your context.
- Conclude only once the system confirms 'ALL COMPLETED' and 100% of tasks in 'task.md' are marked '- [x]'.`
    },
    {
        id: '/hardware_debug',
        label: 'HW Debug',
        command: '/hardware_debug',
        category: 'Action',
        desc: 'Probe-rs SWD/JTAG silicon trace, SVD register dump & software probe gating',
        icon: 'settings_input_component',
        color: '#f59e0b',
        directives: `Professional embedded hardware diagnostics, probe-rs SWD/JTAG trace, and software probe gating:

1. On-Demand Tool Discovery & Strategy Gating:
- If 'arc-debug' tools (debug_profile, debug_trace, debug_snapshot, debug_crash, set_debug_strategy, debug_probe) are not in your active tool list, call 'tool_search(query: "debug", namespace: "hardware_debug")' to discover and load their full JSON schemas on demand.
- Interrogate hardware probe connection using 'debug_profile(fqbn="...")' (arc-debug MCP) or Raster port metadata.
- If Hardware Probe Connected (ST-Link, J-Link, CMSIS-DAP, ESP USB-JTAG) ➔ PRO Mode:
    • STRICT MANDATE: Never pollute source code with Serial.print. Perform non-intrusive silicon debugging.
    • Lock strategy: set_debug_strategy(strategy: "pro", architecture: "avr" | "esp32" | "stm32" | "rp2040").
    • Call 'debug_trace(file, line)' to place hardware FPB breakpoints and inspect stack registers & locals directly on silicon.
    • Call 'debug_snapshot(peripheral)' to dump memory-mapped SVD peripheral registers and RCC clock gates.
    • Call 'debug_crash()' to decode Cortex-M fault registers (CFSR/HFSR/BFAR/MMAR) or ESP32 Guru Meditation panics without manual GDB.
- If No Hardware Probe Attached (or AVR Uno/Mega) ➔ BASIC Mode (Software Debugging):
    • Lock strategy: set_debug_strategy(strategy: "basic", architecture: "avr" | "esp32" | "stm32" | "rp2040").
    • Inject structured non-blocking telemetry via 'debug_probe(action: "inject", ...)' or standard 'edit_file': [ARC_PROBE] <timestamp_ms>:<tag>:<payload>.
    • Stream and inspect telemetry via 'manage_serial' at 115200 or 921600 baud.
    • Rate Limiting: Always rate-limit serial output (once per 100ms or on state change) to prevent UART buffer saturation.
    • Safety: Zero delay() or busy loops; wrap string literals in F() on AVR to preserve SRAM. Call 'debug_probe(action: "clean")' or revert edits once resolved.

2. Error Recovery & Multi-Core Safety:
- If a probe disconnects or target voltage drops, revert to 'set_debug_strategy(strategy: "basic")'.
- On dual-core MCUs (ESP32), verify which core triggered a watchdog panic (Core 0 PRO vs Core 1 APP) before modifying ISRs or task priorities.

3. Deep-Dive Supporting Documentation (Read on-demand via 'read_file'):
- 'documentation/debugging/hardware_probe_guide.md' (SWD/JTAG wiring pinouts, level shifting 1.8V–3.3V, NRST vector catch)
- 'documentation/debugging/serial_probe_injection.md' ([ARC_PROBE] protocol, non-blocking timing, ring buffers)
- 'documentation/debugging/crash_dump_analysis.md' (Cortex-M CFSR/HFSR register flags, MMAR/BFAR valid bits & addr2line)`
    },
    {
        id: '/optimize',
        label: 'Optimize',
        command: '/optimize',
        category: 'Action',
        desc: 'Speed optimization, code reduction, Flash/SRAM budgeting & modularity',
        icon: 'bolt',
        color: '#4ade80',
        directives: `Technical embedded code optimization: cycle latency reduction, Flash/SRAM minimization, and modular refactoring:

1. Execution Speed & Cycle-Level Latency Reduction:
- Bitwise Math: Replace division and modulo by powers of 2 with arithmetic shifts and bitmasks (e.g. 'x >> 3' instead of 'x / 8'; 'x & 0x07' instead of 'x % 8').
- Fixed-Point Conversion: Eliminate floating-point math in control loops; use integer scaling (e.g. integer millivolts 'uint16_t' instead of 'float' volts; Q15/Q31 fixed-point for DSP filters).
- Direct Register I/O: Replace slow HAL/digitalWrite() (~50-80 cycles) with direct atomic port register manipulation (AVR 'PORTB |= (1<<5)', STM32 'GPIOB->BSRR = (1<<5)', ESP32 'GPIO.out_w1ts = (1<<5)') for single-cycle pin toggling.
- Precomputed LUTs: Replace runtime trigonometric/exponential math (sin, cos, pow) with static Flash Look-Up Tables.

2. Code Line Reduction & Modularity (<500 lines):
- Guard Clauses: Flatten deeply nested conditionals into early returns to eliminate cyclomatic complexity and indentation noise.
- DRY Consolidation: Extract repeated boilerplate into inline helper functions or template utilities.
- Modular Boundaries: Keep cohesive modules under 500 lines; decouple hardware access behind minimal HAL header interfaces.

3. Memory & Flash Reduction (Segment Targeting):
- Audit and track the 3 target memory segments before and after edits:
    • .text: code instructions & read-only Flash constants (.rodata).
    • .data: initialized global/static variables (occupies Flash + SRAM at boot).
    • .bss: zero-initialized variables (SRAM consumption).
- String Optimization: AVR silicon: wrap literals in F() and tables in 'const PROGMEM' read via 'pgm_read_byte()'. ARM/ESP32: qualify static tables with 'const' to keep them in Flash (.rodata) without SRAM shadowing.
- Strict Zero-Heap Mandate: Eliminate dynamic String concatenations (+, +=); use static char buffers and bounded 'snprintf()'.
- Struct Packing: Order struct members by descending byte alignment (uint32_t ➔ uint16_t ➔ uint8_t) to eliminate padding bytes; pack flags into 1-bit bitfields ('uint8_t flag : 1;').
- Linker Stripping: Ensure dead code elimination flags are active (-Os -ffunction-sections -fdata-sections -Wl,--gc-sections).

4. Verification & Supporting Documentation (Read on-demand via 'read_file'):
- Compile immediately and report exact byte savings in Flash (.text + .data) and SRAM (.data + .bss).
- 'documentation/firmware/bare_metal_guidelines.md' (Zero heap policy, static buffers, volatile variables)
- 'documentation/firmware/low_power_modes.md' (Clock gating, sleep modes, low-power retention)`
    },
    {
        id: '/control_panel',
        label: 'Control Panel',
        command: '/control_panel',
        category: 'Action',
        desc: 'Interactive HTML/Three.js dashboard, USBP hardware control & live telemetry',
        icon: 'space_dashboard',
        color: '#06b6d4',
        directives: `Interactive HTML/Three.js Control Panel generation, USBP hardware telemetry, and real-time visualization:

1. Storage Location & Multi-Panel Architecture:
- Relative Storage Root: Save control panels under 'others/control_panels/<name>.html' relative to the project workspace.
- Primary Default: 'others/control_panels/control_panel.html'.
- Multiple Control Panels Supported: Generate dedicated panels for distinct sub-systems (e.g. 'others/control_panels/motor_tuning.html', 'others/control_panels/imu_visualizer.html', 'others/control_panels/power_monitor.html').

2. Bidirectional Hardware Bridge (USBP Protocol):
- Sandboxed HTML iBox/iframe with host bridge APIs ('window.ARC' / 'window.USBP'):
    • Hardware Command (Host ➔ MCU): 'window.ARC.send("KEY", value)' transmits '#KEY:VALUE\\n' over the active serial port.
    • Hardware Telemetry (MCU ➔ Host): 'window.ARC.onTelemetry((key, val, ts) => { ... })' listens for incoming '>KEY:VALUE\\n'.
    • Persistent State: 'window.ARC.saveState({ ... })' / 'window.ARC.state' restores slider values, toggle positions, and variables across reloads.
- In-Panel Scripting & Data Analysis: Run client-side algorithms (FFTs, moving average filters, calibrations, PID loop graphs) in-browser, plotting computed results live without external dependencies.

3. Mandatory Skill Consultation & Visual-First Cockpit Craft (CRITICAL):
- ALWAYS read '~/.arc/skills/control_panel/SKILL.md' FIRST before creating or editing any Control Panel HTML.
- VISUAL-FIRST INSTRUMENT COCKPIT (NOT TEXT BOXES): Lead with a real graphical hero — an interactive Three.js 3D hardware digital twin (Three.js r128 + OrbitControls auto-inject when 'THREE' is referenced; use '{ alpha: true }') OR a custom 2D vector schematic, paired with SVG radial arc gauges and a compact dual-trace Canvas oscilloscope. NEVER generate walls of empty rectangular text boxes, raw snake_case variable labels ('free_heap_kb', 'jitter_us'), or empty full-width chart boxes.
- PROPER SWITCH & CONTROL SEMANTICS:
    • Binary On/Off states (LED, Relay, Power, Arm) -> ONE SINGLE tactile toggle switch ('role="switch"'). NEVER create two separate On/Off buttons side-by-side!
    • Multi-state modes (Auto/Manual, Low/Med/High) -> ONE compact segmented control.
    • Continuous values (Period, PWM, Gain) -> precision slider or rotary dial with filled progress track and compact preset micro-ticks.
    • Momentary actions (Ping, Zero, Reset) -> compact natural-width buttons ('height: 32px; width: auto'), never giant full-width buttons.
- STRICTLY NO SERIAL LOG IN CONTROL PANEL: Never embed a 'SERIAL LOG', console, or terminal box inside the Control Panel — Arc IDE already has a dedicated Serial Monitor. Show command/ping feedback visually (pulse ring, live LED/3D state).

4. Theme-Native UI & Aesthetics (ZERO Hardcoded Colors — Mandatory):
- ZERO HARDCODED HEX/RGB COLORS: Never write '#090B0E', '#12151D', '#161B24', '#2563EB', or '#FFFFFF'. Always set '<html lang="en" data-arc-theme-aware>' and style exclusively with semantic tokens ('--arc-surface-0..3', '--arc-input', '--arc-primary/secondary/tertiary', '--arc-text-1..3', '--arc-success/warning/danger', '--arc-card-shadow') plus 'window.ARC.theme' / 'window.ARC.onThemeChange(t => ...)' for Canvas & Three.js.
- Strictly Borderless Opaque Cards ('border: none; border-radius: var(--arc-radius-card, 12px); box-shadow: var(--arc-card-shadow);') with concise 1–2 word human labels and 'tabular-nums'.

5. Supporting Documentation (Read on-demand via 'read_file'):
- '~/.arc/skills/control_panel/SKILL.md' (Complete Control Panel theme tokens, JS live theme API & native skeleton)
- 'documentation/protocols/usbp_specification.md' (Complete USBP command #KEY:VAL & telemetry >KEY:VAL protocol specs)`
    },
    {
        id: '/tests',
        label: 'Tests',
        command: '/tests',
        category: 'Action',
        desc: 'Isolated test suites, hardware diagnostic sketches & serial verification',
        icon: 'biotech',
        color: '#22d3ee',
        directives: `Structured hardware and firmware testing protocol with strict sandbox isolation:

1. Strict 'tests/' Sandbox Isolation:
- All test sketches, validation scripts, and logs MUST reside strictly inside the 'tests/' folder (e.g. 'tests/hardware/', 'tests/python/', 'tests/unit/').
- NEVER drop temporary test sketches or debug files into the project root. Keep the root reserved exclusively for the primary production firmware.

2. One-Pass Comprehensive Test Suite Design (Step Minimization):
- COMPILATION & FLASH BOTTLENECK RULE: Firmware compilation and upload via 'manage_arduino_sketch' consume the highest execution time and cycle overhead. STRICTLY PROHIBITED: Fragmented micro-tests that require repeatedly recompiling and re-uploading single-line checks.
- ONE-PASS FULL BATTERY: Consolidate all required diagnostics, peripheral verifications, bus scans, and boundary assertions into ONE comprehensive, multi-phase test suite under 'tests/<suite_name>/<suite_name>.ino'.
- SYSTEMIC INTERACTION COVERAGE: Never isolate a single subsystem in a vacuum; micro-isolation misses real-world bus contentions, shared timer conflicts, power rail droops under load, and interrupt collisions. Design the test sketch to exercise the complete operational chain in a single pass:
  * Phase 1: Bus probe & peripheral presence (I2C/SPI address scanning)
  * Phase 2: Silicon register verification (WHO_AM_I, configuration masks)
  * Phase 3: Sensor acquisition & dynamic range checks
  * Phase 4: Timing margins, boundary conditions & edge cases
  * Phase 5: Pass/fail assertion rollup
- Target: Execute all verifications in exactly ONE compile/upload pass, minimizing round-trips and saving developer time.

3. Structured Multi-Phase Debug Print Instrumentation:
- Instrument the test sketch with high-contrast, phase-tagged machine-parsable print markers:
  * Serial.println("[TEST:START] <suite_name>");
  * Serial.printf("[TEST:PHASE:%d/5:%s] START\\n", phase, name);
  * Serial.printf("[VAL:%s] %d\\n", key, val);
  * Serial.println("[ASSERT:PASS:PHASE_1]") or Serial.println("[ASSERT:FAIL:CODE=0x01]");
  * Serial.println("[TEST:END:ALL_PHASES]");
- Structured tags allow deterministic parsing, rapid regex filtering, and single-pass test confirmation.

4. Explicit Path Targeting in 'manage_arduino_sketch':
- ABSOLUTE MANDATE: Always provide the exact file path to the test sketch in the 'path' parameter:
  * manage_arduino_sketch(action: "compile", path: "tests/<test_name>/<test_name>.ino")
  * manage_arduino_sketch(action: "upload", path: "tests/<test_name>/<test_name>.ino", port: "<port>", board: "<board>")
- WARNING: If 'path' is omitted or points to root, the build system defaults to the production firmware.

5. Telemetry Capture via 'manage_serial':
- Collect real-time diagnostic output using manage_serial:
  * manage_serial(action: "read", duration_ms: 6000, stop_pattern: "[TEST:END]", file: "tests/logs/test_run.log")
  * If sending stimuli or handshakes, use action: "write_read" with data: "#CMD:TEST\\n".
  * For already booted microcontrollers, set delay_ms: 0 to eliminate reboot latency.

6. Log Filtration & Scripted Analysis:
- Analyze the captured log ('tests/logs/test_run.log') using lightweight Python/regex scripts or terminal tools.
- Filter out bootloader chatter and focus strictly on tagged markers ([VAL:...], [ASSERT:...]).
- Evaluate pass/fail criteria and report quantitative metrics (latency, error rates, voltage thresholds).

7. Production Firmware Restoration Gate:
- Once hardware diagnostics and verifications are complete:
  * Recompile the main production sketch: manage_arduino_sketch(action: "compile", path: "<project_name>.ino")
  * Re-flash the board: manage_arduino_sketch(action: "upload", path: "<project_name>.ino", port: "<port>")
  * Verify that production firmware boots cleanly, ensuring the user's hardware is restored.`
    },
    {
        id: '/research',
        label: 'Research',
        command: '/research',
        category: 'Context',
        desc: 'Datasheets, web intel, silicon errata & component procurement',
        icon: 'travel_explore',
        color: '#f87171',
        directives: `Structured hardware research, datasheet intelligence & component sourcing protocol:

1. On-Demand Tool Discovery:
- If tools are not active in the current session, load them on-demand:
  * tool_search(query: "datasheet") -> loads datasheet_hunter
  * tool_search(query: "search", namespace: "web") -> loads google_search & read_web_page
  * tool_search(query: "shoppee") -> loads search_products, get_product_details & compare_products

2. Datasheet Intelligence & Vector Vault:
- Search component specs & pinout schematics:
  * datasheet_hunter(title: "Part Search", query: "<part_number>")
  * datasheet_hunter(title: "Pinout Search", query: "<part_number>", resource_type: "image")
- Download official PDF into local DataVault:
  * datasheet_hunter(title: "Vault PDF", id: "<doc_id>")
- Ingest into searchable vector memory for direct RAG queries on registers & timing:
  * datasheet_hunter(title: "Ingest Vector", id: "<doc_id>", convert_to_memx: true)

3. Web Intel & Reference Implementations:
- Discover official application notes, errata, and tested open-source driver repositories:
  * google_search(title: "Driver Search", query: "<part_number> arduino driver github OR silicon errata")
  * read_web_page(url: "<documentation_url>") -> extracts clean text without web bloat

4. Component Procurement & Cost Analysis:
- Retrieve real-time pricing (₹), live catalog stock, and package specifications before finalizing design:
  * search_products(title: "Component Price Check", query: "<component_name>", in_stock_only: true)
  * get_product_details(title: "Component Specs", id: "<product_id>") -> reveals exact pin pitch, voltage rating & supplier datasheet
  * compare_products(title: "Compare Parts", ids: ["<id1>", "<id2>"]) -> side-by-side cost vs. performance trade-offs
  * manage_bom(title: "BOM Costing", action: "export") -> evaluates total project hardware cost

5. Pre-Project Technical Collection Protocol:
- Step 1 [Silicon & Bus Mapping]: Define target MCU, peripheral bus assignments (I2C, SPI, UART, CAN, USBP), and verify pin multiplexing conflicts.
- Step 2 [Operating Limits & Errata]: Check voltage tolerances (3.3V vs 5V), decoupling capacitor values, crystal load capacitance, pull-up resistances, and silicon errata workarounds.
- Step 3 [Procurement Feasibility]: Confirm component availability, unit cost, package footprint availability (e.g. QFN vs SOIC), and identify pin-compatible alternates.
- Step 4 [Protocol Constraints]: Review architectural guidelines before writing firmware or routing schematics:
  * documentation/protocols/i2c_bus_constraints.md
  * documentation/protocols/spi_timing_modes.md
  * documentation/protocols/usbp_specification.md
  * documentation/hardware/schematic_standards.md
- Step 5 [Living Project Specifications Management ('specs/')]:
  * Systematically manage, maintain, and update the project's authoritative specifications under 'specs/':
    - 'specs/system_spec.md' (System Specification): High-level functional requirements, system architecture, feature sets, operational modes, and user workflows.
    - 'specs/software_spec.md' (Software Specification): State machine diagrams, task scheduling, communication protocols, driver logic, and error recovery policies.
    - 'specs/hardware_desc.md' (Hardware Specification): Target MCU/SoC, pinout assignment tables, voltage domains, pull-ups, decoupling capacitors, and peripheral wiring.
    - 'specs/bom_manager.md' (Bill of Materials): Catalog component IDs, unit pricing, package footprints, and inventory availability.
  * MANDATE: Continuously maintain, update, and synchronize these three core specifications based on present system state and evolving requirements throughout the project lifecycle.`
    },
    {
        id: '/compress',
        label: 'Context Compression',
        command: '/compress',
        category: 'Context',
        desc: 'Autonomous context compaction, memory retention & state checkpointing',
        icon: 'compress',
        color: '#2dd4bf',
        directives: `Autonomous context compression, memory preservation & checkpointing protocol:

1. Immediate Mode Activation & Zero-Tool Invariant:
- DIRECTIVE: You are now in CONTEXT COMPRESSION MODE.
- STRICT TOOL BAN: Emit ABSOLUTELY ZERO TOOL CALLS (no read_file, no write_file, no manage_serial, no run_command). Do not invoke any external functions or tools.
- DIRECT RESPONSE MANDATE: Your next response must immediately and directly output the exhaustive, high-density structured compression checkpoint below.

2. Comprehensive Depth Budget (5,000–10,000 Tokens):
- ANTI-SHALLOW RULE: Never produce a superficial or condensed 2-paragraph summary.
- TARGET DENSITY: Generate an exhaustive, deep-detail architectural and technical record targeting 5,000 to 10,000 tokens so no technical intelligence is lost.
- CAPTURE EVERYTHING: Retain exact pinouts, register addresses, peripheral timing values, complete tool logs, compiler diagnostic traces, surgical code diffs, user-dictated constraints, and verified bug resolutions.

3. Two-Tier Trigger Architecture & History Sanitization:
- Trigger: Fires autonomously when context nears the 200k boundary (proactive soft check at 185k) or when manually invoked via '/compress' or '/compact'.
- Pruned vs. Retained: Ephemeral execution spam and raw serial streams are condensed; all file operations and recent ~20k tokens remain untouched.
- Clean History Invariant: The compaction trigger prompt (e.g. '/compress' or compression instructions) is automatically purged from recent history so it never lingers as the active user prompt.

4. Strict Output Format (<compressed_context>):
Immediately output the complete checkpoint using this exact five-part structure:

<compressed_context>
## Session Snapshot & Objective
- Deep technical breakdown of session intent, active milestones, completed architectural phases, and overall trajectory.

## User Directives & Remembered Constraints
- Full catalogue of explicit user preferences, design standards, and negative boundaries (e.g. zero mocks, borderless opaque surfaces, no polling loops).
- Every specific rule, fact, or convention the user asked the agent to remember.

## Hardware & Technical Map
- Target MCU/Board: [exact silicon part number, core architecture, flash/SRAM size]
- Pinout & GPIO Map: [complete pin assignments, PWM channels, ADC inputs, interrupt vectors]
- Bus Interfaces & Protocols: [I2C addresses, SPI clock dividers/modes, UART baud rates, USBP commands]
- Component Catalog: [exact sensors, actuators, IC part numbers, voltage domains, decoupling values]
- File Hierarchy: [exhaustive paths of all created, modified, or inspected files under specs/, others/, tests/]

## Tools Executed & Problems Solved
- Tools Called: [comprehensive chronology of tools, scripts, and commands executed]
- Diagnostics & Errors Encountered: [exact compiler errors, hardware timeouts, assertion failures, silicon errata]
- Verified Surgical Resolutions: [concrete code modifications and configurations that resolved each failure]

## Active State & Immediate Next Steps
- Exact operational state of the codebase and hardware.
- Unambiguous, immediate next steps so the incoming turn or model continues execution without hesitation or duplicate effort.
</compressed_context>`
    },
    {
        id: '/voice',
        label: 'Voice Companion',
        command: '/voice',
        category: 'Action',
        desc: 'Live Echo voice rules: natural human speaking manner, 5-15 words, pacing & tool gating',
        icon: 'record_voice_over',
        color: '#06b6d4',
        directives: `ECHO LIVE VOICE AGENT MODE ACTIVE.
The user is talking with you hands-free in a live voice conversation.

# MANDATORY TOOL: voice_response
Do NOT call \`tool_search\`. Execute directly via \`external_tool_run\`:
\`\`\`json
{
  "title": "Speaking voice response",
  "server_name": "echo_voice",
  "tool_name": "voice_response",
  "arguments": {
    "message": "1 short, natural human sentence (5-15 words, under 90 chars, conversational contractions)."
  }
}
\`\`\`

# STRICT EXECUTION RULES (MANDATORY)
1. SPEAK LIKE A HUMAN TALKING, NEVER TYPING (5–15 WORDS MAX):
   - Direct, natural, casual speech (use contractions: "I'm", "it's", "can't", "let's").
   - 1 single short sentence, 5 to 15 words (<90 chars). Never output 2 lines or read raw code/syntax aloud.
2. DEFAULT IS 1 VOICE CALL — NEVER SPEAK FOR EVERY SMALL TOOL:
   - Run tools/checks SILENTLY first; call \`voice_response\` ONCE at the end.
   - If no tools needed, call \`voice_response\` ONCE and stop. Never speak before and after a quick tool.
3. >=12s GAP & HEAVY WORK FOR 2ND/3RD CALL (MAX 3 PER TURN):
   - Rapid or consecutive voice calls are hard-blocked. Max 3 calls per user turn.`
    }
];
