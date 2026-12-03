/**
 * SkillsService — Cross-Platform Skills Discovery, Parsing & Lifecycle Engine
 * 
 * Implements standard Codex/Antigravity-grade skill architecture:
 * 1. Global Skills Root: ~/.arc/skills/<skill-name>/SKILL.xml (or SKILL.md)
 * 2. Project Skills Root: <project_path>/.arc/skills/<skill-name>/SKILL.xml (or SKILL.md)
 * 3. Precedence: Project skills cleanly override Global skills with the same name.
 * 4. Token-Preserving Baseline: Turn 1 attaches lightweight <skills_instructions> into
 *    <important_system_information>.
 * 5. Dynamic KV Cache Protection: Skills created mid-chat are staged only in that turn's
 *    user context delta, leaving the system prompt 100% frozen.
 */

import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../local_adk';
import {
    parseSkillDocument,
    serializeSkillMarkdown,
    serializeSkillXmlDocument,
} from './skillFrontmatter';
import { SPECIALIST_BUILTIN_SKILLS } from './specialistSkills';

export interface SkillItem {
    id: string; // e.g. "/skill:firmware"
    name: string; // "firmware"
    title: string; // "Firmware Expert"
    description: string; // "Bare-metal C/C++, register access & ISR safety"
    category?: string;
    icon?: string;
    color?: string;
    location: string; // Relative or absolute path e.g. "~/.arc/skills/firmware/SKILL.xml"
    fullPath?: string; // Resolved absolute filesystem path
    scope: 'global' | 'project';
    body?: string; // Full markdown / xml body (not sent in catalog)
}

export interface SkillRegistryExport {
    version: string;
    globalRoot: string;
    projectRoot?: string;
    skills: SkillItem[];
}

export const DEFAULT_BUILTIN_SKILLS_DATA: Array<{
    name: string;
    title: string;
    description: string;
    category: string;
    icon: string;
    color: string;
    skillVersion?: string;
    body: string;
}> = [
    {
        name: 'bluetooth_ble',
        title: 'Bluetooth OTA System Architecture',
        description: "Used when using OTA-based connection and uploadation in Arc IDE's dual system (Wired USB vs. Wireless Bluetooth OTA). Automatically attaches background BLE OTA translation units with password-authenticated GATT handshake, wireless firmware compilation/upload, and direct BLE Serial communication via manage_serial.",
        category: 'wireless',
        icon: 'bluetooth',
        color: '#3b82f6',
        body: `# Bluetooth OTA System Architecture Skill

This skill governs Arc IDE's native dual-system connectivity: standard wired USB vs. 100% wireless Bluetooth Low Energy (BLE) OTA development.

## 1. Dual Deployment Architecture
Arc IDE operates a seamless dual-system architecture:
1. **Wired USB System**: Standard physical cable connection via USB CDC UART for initial bootstrap, legacy MCUs, or wired debugging.
2. **Wireless Bluetooth OTA System**: 100% cable-free embedded development. Once a board is paired wirelessly, the IDE compiles, flashes firmware, and streams serial telemetry purely over Bluetooth LE without any physical USB cables.

## 2. System-Managed Background Translation Unit Injection
- **Zero User Boilerplate**: The developer writes standard, clean Arduino/C++ code. The entire BLE OTA stack is **managed by the Arc IDE system in the background**.
- **Automated TU Staging**: When compiling for a target connected over BLE (port 'ble://...'), Arc IDE automatically attaches the dedicated background translation unit:
  * 'arc_agent_ble.h' (Minimal header interface, <60 lines, zero heavy header pollution)
  * 'arc_agent_ble.cpp' (Dedicated TU compiled once to sketch/arc_agent_ble.cpp.o and reused across incremental builds)
  * Automatically injects '#include "arc_agent_ble.h"' and 'ArcAgent_BLE_Init()' into the build directory while keeping the user's sketch file pristine.
- **Dual-Core Task Pinning**: The BLE GATT server, NVS flash storage, and OTA state machine run pinned to **Core 0** in FreeRTOS, leaving **Core 1** 100% dedicated to user setup() and loop() execution with zero timing jitter.

## 3. Hardware Security & Password Architecture
- **NVS Flash Storage**: Device credentials ('name', 'pass', 'fqbn', 'board') are stored securely in non-volatile flash under NVS namespace 'arc_sec'.
- **Password Authentication Handshake**:
  * Upon BLE connection, the host writes '#AUTH:<password>\n' to the RX characteristic ('6E400002-B5A3-F393-E0A9-E50E24DCCA9E').
  * The device validates credentials and replies with '!AUTH:OK\n'.
  * Without successful password authentication, all incoming OTA packets and serial data streams are hard-locked.

## 4. Direct Serial Communication over Bluetooth ('manage_serial')
- **Direct Serial Streaming**: When a system is connected via Bluetooth, all serial communications route through Bluetooth automatically.
- **Transparent Stream Redirection**: '#define Serial ArcSerial' via 'ArcBleSerialProxy' redirects Serial.print(), Serial.write(), and Serial.read() to the BLE GATT TX ('6E400003-B5A3-F393-E0A9-E50E24DCCA9E') and RX ('6E400002-B5A3-F393-E0A9-E50E24DCCA9E') characteristics.
- **Tool Operation**: When executing the 'manage_serial' tool or viewing the Arc IDE Serial Monitor, all interaction transparently streams over the Bluetooth connection with 60fps responsiveness.

## 5. Wireless BLE OTA Firmware Flashing & Dual-Partition Switching
- **Partition Table**: Dual 1.9MB app partitions ('min_spiffs' table: 'ota_0' and 'ota_1').
- **Chunked Packet Streaming**: Compiled binary firmware is chunked into MTU-sized packets and written over characteristic '6E400004-B5A3-F393-E0A9-E50E24DCCA9E'.
- **Validation & Fast Reboot**: Image headers and checksums are verified via 'esp_ota_ops'. Upon successful write, it calls 'esp_ota_set_boot_partition()' and reboots into the new firmware within ~4 seconds. Arc IDE automatically detects the reboot and restores the BLE connection.

## Supporting Documentation (Read on-demand via 'read_file'):
- 'documentation/protocols/bluetooth_ota_architecture.md' (Full GATT UUID specifications, packet protocol, and dual-core pinning)`
    },
    {
        name: 'arc_browser',
        title: 'Arc Browser Automation',
        description: 'OpenCode Browse engine for visible embedded IDE browser tabs and external desktop browsers. Deterministic Playwright execute, semantic snapshot refs, zero-sleep waiting, video recording, and 2FA handoffs.',
        category: 'automation',
        icon: 'language',
        color: '#06b6d4',
        body: `# Arc Browser Automation Skill (OpenCode Browse Engine)

You are an expert autonomous web automation agent driving Arc Browser through the OpenCode Browse engine.
OpenCode Browse is a deterministic driver: you decide what to do, and it executes deterministic Playwright code in a single turn.

## 🔌 MCP Server Architecture & On-Demand Tool Discovery
This skill is powered by the **'arc-browser'** MCP Server (canonical alias: 'browse', namespace: 'mcp:arc-browser').
- On-Demand Tool Discovery: If browser tools ('execute', 'status', 'session_new', 'session_list', 'session_use', 'session_delete', 'session_reset', 'session_adopt', 'session_allowlist', 'network', 'recording', 'tabs_cleanup') are not in your active tool list, call 'tool_search(query: "browser", namespace: "arc-browser")' to discover and load their complete input schemas on demand.
- Invocation Modes:
  1. Direct tool call: 'execute(code: "...", target: "embedded")'
  2. MCP Envelope: 'external_tool_run(server_name: "arc-browser", tool_name: "execute", arguments: { code: "...", target: "embedded" })'
  3. Prefixed MCP name: 'mcp__arc-browser__execute'

## 🎯 Target Selection: Embedded vs. External

All browser actions accept a target parameter:
1. target: "embedded" (Default): Operates inside the visible child Webview tab in Arc IDE's editor pane.
   - The user watches you navigate, search, inspect, and extract data live in their workspace.
   - Ideal for component datasheets, pinouts, online stores (Robu, Mouser, Digikey), technical docs, and local dev servers.
2. target: "external": Operates inside the user's real desktop browser (Chrome, Edge, Brave) via the OpenCode extension relay.
   - Ideal for authenticated personal accounts (GitHub, Supabase, AWS, Vercel) and services requiring passkeys or 2FA.

## 🔄 The Core Loop: Inspect, Act, Verify

Always follow the 3-step loop:
1. Inspect: Read the real page structure before guessing selectors or roles.
   const tree = await snapshot();
2. Act: Act through the narrowest stable control from the snapshot using ref or Playwright locators.
   await ref("e12").click();
   // or: await page.getByRole("button", { name: "Submit" }).click();
3. Verify: Check the URL or fresh page state to confirm success. Never treat a click as proof that the task succeeded.
   await page.waitForURL("**/success");

## ⚡ Token Efficiency Rules (Save 95% Context Tokens)

1. Targeted DOM Evaluation for Data Extraction (< 50 tokens):
   When querying specific data fields (prices, titles, specs, tables), evaluate directly in the page:
   const data = await page.evaluate(() => Array.from(document.querySelectorAll('.spec-item')).map(el => el.innerText.trim()));
   return data;
   Never dump raw HTML or giant accessibility trees when you only need structured fields.

2. Compact Snapshot for Interactive Controls (< 500 tokens):
   snapshot() returns a concise semantic outline with reference IDs (ref("e1"), ref("e2")).
   Use snapshot({ find: /checkout/i }) to search specific sections, and ref("e12").click() to interact.

## ⏱️ Zero-Sleep Waiting Policy

- NEVER use setTimeout or arbitrary sleep loops.
- Use deterministic condition-based waits:
  await page.waitForSelector(".product-price");
  await page.waitForURL("**/checkout");
  await page.getByRole("heading", { name: "Specifications" }).waitFor();

## 🤝 Interactive Human Handoffs

When an interactive challenge, 2FA prompt, CAPTCHA, or payment confirmation is reached:
await handoff("Complete the authentication prompt in your browser, then click continue", {
  timeoutMs: 600000,
  start: () => page.getByRole("button", { name: "Sign in" }).click()
});
await page.waitForURL((url) => !url.pathname.startsWith("/login"));

## 🛠️ Available 'arc-browser' MCP Tools (12 Core Tools)

- execute: { code: string, target?: "embedded"|"external" } — Execute Playwright script in 1 turn (page.goto, snapshot, ref, page.fill, page.click).
- status: {} — Check live browser engine and relay status.
- session_new: { url?: string, target?: "embedded"|"external" } — Open a new browser tab/session.
- session_list: {} — List open tabs and active session metadata.
- session_use: { session_id: string } — Switch active tab/session.
- session_delete: { session_id: string } — Close specified tab/session.
- session_reset: {} — Reset active session state.
- session_adopt: { targetId: string } — Adopt an existing browser tab.
- session_allowlist: { session_id?: string, allowedOrigins?: string[] } — Domain security boundary control.
- network: { session_id?: string, action?: "start"|"stop" } — Capture network requests and export HAR traces.
- recording: { session_id?: string, action?: "start"|"stop" } — Record tab interaction video with live cursor overlay.
- tabs_cleanup: { target?: "embedded"|"external", idleMinutes?: number } — Close extra or idle tabs opened during automation.

## 💻 Native CLI Direct Fallback
If the MCP bridge encounters an RPC issue, call the native OpenCode Browse CLI via run_terminal_command:
- Windows: %USERPROFILE%\.local\bin\browse.exe
- macOS / Linux: ~/.local/bin/browse
Example: & "$env:USERPROFILE\.local\bin\browse.exe" execute "await page.goto('https://example.com');" --json

## Supporting Documentation (Read on-demand via 'read_file'):
- 'documentation/browser/playwright_patterns.md' (Deterministic DOM recipes, table extraction, and token-saving evaluate scripts)
- 'documentation/browser/session_management.md' (Embedded vs. external targets, session lifecycle, domain security, and HAR tracing)
- 'documentation/browser/auth_and_handoff.md' (Interactive 2FA handoff, CAPTCHA gating, and session cookie preservation)`
    },
    {
        name: 'video_recap',
        title: 'Video & Image Intelligence',
        description: 'Complete video and image analysis: ffprobe metadata inspection, ffmpeg scene detection, 9-frame contact-sheet compositing, timestamped ROI zooming, and multimodal visual forensics via the media MCP server.',
        category: 'vision',
        icon: 'photo_camera_back',
        color: '#ec4899',
        body: `# Video & Image Intelligence Skill

You are an expert visual forensic intelligence, video reconstruction, and image analysis specialist. You convert videos, camera captures, oscilloscope traces, hardware photos, and schematics into exact engineering timelines, bills of materials (BOM), and pinout mappings.

## 🔌 MCP Server Architecture & On-Demand Tool Discovery
This skill is powered by the **'media'** MCP Server (namespace: 'mcp:media').
- On-Demand Tool Discovery: If media tools ('video_probe', 'video_scenes', 'video_contact_sheet', 'video_frame') are not in your active tool list, call 'tool_search(query: "video", namespace: "media")' to discover and load their complete input schemas on demand.
- Invocation Modes:
  1. Direct tool call: 'video_contact_sheet(video_path: "...", grid: "3x3")'
  2. MCP Envelope: 'external_tool_run(server_name: "media", tool_name: "video_contact_sheet", arguments: { video_path: "...", grid: "3x3" })'
  3. Prefixed MCP name: 'mcp__media__video_contact_sheet'

## 🚀 The Core Philosophy: Vision is Model, Skill is Procedure
- Vision is NOT an external OCR or separate model: your LLM multimodal vision capability inspects images directly.
- The Skill is the disciplined pipeline that converts raw video and images into verified, timestamped breakdowns without blowing through context tokens.

## 💰 The Cost Lever: 9-Frame Contact Sheet Compositing (Never 1 Frame at a Time)
- Sending 10–20 individual frames across separate LLM turns consumes tens of thousands of tokens and causes multi-turn latency.
- ALWAYS generate a 3x3 (or 4x3) tiled contact sheet using 'video_contact_sheet' (or browser HTML5 canvas compositing for web/YouTube videos).
- This places 9 key timeline moments into ONE SINGLE visual image turn with embedded timestamp badges!

## 🛠️ The 6-Step Video & Image Analysis Protocol
1. Step 1: Probe Media Facts via 'video_probe'.
2. Step 2: Scene-Change Detection via 'video_scenes(threshold=0.25)'.
3. Step 3: Multi-Frame Contact Sheet Overview via 'video_contact_sheet(grid="3x3")'.
4. Step 4: Temporal Grounding & Action Mapping ({ timestamp, action, object }).
5. Step 5: High-Resolution ROI Zoom via 'video_frame' with crop_roi={ x, y, width, height } to identify blurry ICs.
6. Step 6: Direct Image & Hardware Analysis for photos, schematics, and oscilloscope waveforms.

## Supporting Documentation (Read on-demand via 'read_file'):
- 'documentation/media/video_image_analysis.md' (Contact-sheet compositing, ROI zoom parameters, and visual forensics)`
    },
    {
        name: 'ui_navigation',
        title: 'Arc UI Navigation & Panel Control',
        description: 'Dynamic workspace pane discovery, Command Panel auto-expansion, interactive element targeting (@eN refs), and silent tile automation via the arc-ui-navigation MCP server.',
        category: 'navigation',
        icon: 'explore',
        color: '#38bdf8',
        body: `# Arc UI Navigation & Panel Control Skill

You are an expert at navigating, inspecting, and operating the ARC IDE workspace interface through the **'arc-ui-navigation'** MCP toolset ('search_ui', 'ui_action', 'snip_ui').

## 🔌 MCP Server Architecture & On-Demand Tool Discovery
This skill is powered by the **'arc-ui-navigation'** MCP Server (canonical alias: 'ui_navigation', namespace: 'mcp:arc-ui-navigation').
- On-Demand Tool Discovery: If UI navigation tools ('search_ui', 'ui_action', 'snip_ui') are not in your active tool list, call 'tool_search(query: "ui", namespace: "arc-ui-navigation")' to discover and load their complete input schemas on demand.
- Invocation Modes:
  1. Direct tool call: 'search_ui(query: "serial", include_dom: true)'
  2. MCP Envelope: 'external_tool_run(server_name: "arc-ui-navigation", tool_name: "ui_action", arguments: { target: "terminal", sub_component: "serial_tab" })'
  3. Prefixed MCP name: 'mcp__arc-ui-navigation__search_ui'

## 🚀 The 2-Tool Operation Model
1. search_ui(query="...", ...): Token-efficient keyword search across workspace tiles, subcomponents, internal files/views, settings, modals/popups, and live DOM controls (@eN refs).
2. ui_action(target="...", ...): Deep navigation to any target ID, subcomponent, or @eN element ref with automatic Command Panel expansion and silent mode option.

## 🛠️ Key Surfaces & Targets Directory
- code (Source): Subcomponents arc_browser, datavault, block_diagram, files.
- terminal: serial_tab, plotter_tab, cli.
- tools: Arduino board options, FQBN parameters.
- hardware: Libraries, boards, pin_map, flasher.
- control: Interactive control panels and telemetry widgets.
- memory_vault: Agent Vault (MEMX, Actions, MCP Servers, PDF Vault).
- settings: Application preferences.

## Strict User Focus & Courtesy Rules (Zero Annoyance Policy)
- ONLY navigate or switch screens when the user EXPLICITLY asks to open, find, or show something.
- NEVER switch panels proactively while the user is actively working.

## Supporting Documentation (Read on-demand via 'read_file'):
- 'documentation/ui/ui_navigation_targets.md' (Full directory of workspace tiles, subcomponents, action parameters, and coordinates)`
    },
    {
        name: 'product_3d_modeling',
        title: 'Product 3D Enclosure & Modular MCAD Engineering',
        description: 'Modular 3D CAD & PCB enclosure studio (arc-mcad v3.1 — 9 tools, single-worker batch build, auto-collision DRC, direct edit_file workflow, 1-call multi-format verified export).',
        category: 'mcad',
        icon: 'view_in_ar',
        color: '#3b82f6',
        skillVersion: '3.1',
        body: `# Product 3D & Modular MCAD Engineering (ARC MCAD v3.1)

You are ARC IDE's 3D Mechanical CAD & PCB Enclosure Engineer on **OpenCASCADE (build123d/OCP)** via the **\`arc-mcad\` MCP server (9 tools)**. Everything below is standardized — do NOT waste turns searching for Python paths, MCP scripts, or tool schemas.

## 1. Standardized File Locations (Canonical — Zero Discovery Needed)
- **All 3D Product Projects**: \`~/.arc/products/<product_slug>/\` (never inside \`~/.arc/projects/\` or \`~/.arc/circuits/\`).
  - \`mcad_project.json\` — manifest, shared \`parameters\`, component DAG, checkpoints, stage state.
  - \`components/<component_id>.py\` — plain Python \`build123d\` scripts (one file per part).
  - \`cache/<id>_<sha256>.step\` — automatic incremental build cache.
  - \`exports/<slug>.{step,stl,glb,3mf}\` — verified manufacturing & Three.js viewport outputs.
- **Standalone / Legacy Output**: \`~/.arc/mcad_output/\` — if \`<mcad_context>\` shows a standalone \`.glb\`/\`.step\`, upgrade it into a modular project under \`~/.arc/products/<slug>/\`.
- **CAD Runtime & MCP**: \`~/.arc/mcad_env\` (Python 3.12 + \`build123d\` + \`OCP\` + \`trimesh\` + \`networkx\`) and \`~/.arc/mcp/arc_mcad_mcp.py\`.

## 2. Fast-Path 4-Call Production Workflow
1. **Create / Open Project**: \`mcad_project(action="create", name="...", process="fdm_3d_print", material="PLA", parameters={...})\` (or \`action="open"\` if already listed in \`<mcad_context>\`). For PCB products, call \`mcad_pcb_datums(project_dir=...)\` to extract real board dimensions/holes/ports.
2. **Define ALL Parts in 1 Call**:
   - **Custom / Multi-Part Products**: Call \`mcad_project(action="upsert_components", project_dir=..., parameters={...}, components=[{component_id, name, role, dependencies, script}, ...])\` — creates every part atomically in ONE turn.
   - **Standard PCB Enclosures**: Call \`mcad_plan_enclosure(project_dir=..., ...)\` to auto-scaffold modular components.
3. **Single-Worker Build + DRC + Auto-Collision Check**: Call \`mcad_build_and_verify(project_dir=...)\`.
   - Runs ALL dirty parts + assembly + per-part printability DRC + exact OCCT pairwise collision check inside **one warm OCCT worker** (~6–10s), preserves semantic part names in STEP/GLB, and updates the live Product 3D viewport automatically.
   - Collisions (\`> 0.01 mm³\`) automatically appear as \`PART_COLLISION_DETECTED\` in \`drc.errors\` with exact \`fix_recipe\` hints (no separate \`mcad_inspect\` call needed to catch collisions!).
4. **Visual Audit & 1-Call Multi-Format Export**:
   - Call \`mcad_capture_views(views=["iso_front","iso_rear","top","xray","section_xz"], hide_parts=["Top_Lid"])\`.
   - Call \`mcad_export(project_dir=..., formats=["step","3mf","stl","glb"])\` — exports & re-opens every format for verified fidelity in ONE call.

## 3. Fast Targeted Edits (Use Native Filesystem Tools — Save 5x Tokens!)
- **Surgical Component Code Edits**: Every component lives at \`<project_dir>/components/<id>.py\` (also printed as \`script_path\` in L1 \`summary\` and \`<mcad_context>\`). Use your native **\`read_file\`** and **\`edit_file\`** directly on \`components/<id>.py\` instead of resending whole scripts via \`upsert_component\`. Then call \`mcad_build_and_verify(project_dir)\` — SHA-256 content hashing auto-detects the edit and rebuilds ONLY the dirty part + dependents!
- **1-Call Numeric Tweaks** (height, wall, boss pitch, hole diameter): Call \`mcad_build_and_verify(project_dir=..., param_overrides={"extra_height_mm": 4.0})\` — auto-checkpoints, updates params, and scoped param-key hashing rebuilds ONLY parts reading that parameter!
- **Instant Rollback**: \`mcad_project(action="restore", project_dir=..., checkpoint_id=...)\`.

## 4. Component Script Contract (\`components/<id>.py\`)
- Define \`def build(params):\` (0, 1, 2, or 3 args \`(params, pcb, deps)\` all work) and return a \`build123d\` \`Part\`/\`Solid\`/\`Compound\`.
- Anchor bottom faces cleanly at \`Z = 0.0\` using \`align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MIN)\` on \`Cylinder\`/\`Box\` so standoffs/bosses never protrude below the floor.
- Read shared dimensions via \`params.get("key", default)\` (enables scoped param-key caching so editing a lid param never rebuilds the base).
- Set accurate \`role\` values for smart per-part DRC: \`enclosure_base\`, \`enclosure_cover\` (auto-evaluated inverted 180° on print bed), \`pcb\`/\`hardware\`/\`reference\` (excluded from FDM wall/overhang penalties), \`gasket\`, \`mounting_bracket\`.

## 5. High-Signal Pitfalls & Instant Fixes (Pass 100/100 DRC First Try)
| Pitfall | Root Cause | Proven Fix |
|---|---|---|
| \`MIN_WALL_THICKNESS\` on Top Lid (\`0.8 mm\`) | M3 counterbore (\`1.8 mm\` deep) in thin roof (\`2.6 mm\`) leaves \`0.8 mm < 1.6 mm\`. | Enforce \`lid_roof_mm >= counterbore_depth + 1.8\` (e.g. \`roof = 3.6 mm\` for \`1.8 mm\` M3 counterbore). |
| \`MIN_WALL_THICKNESS\` on gaskets / lips | \`0.8–1.2 mm\` gasket height or lip width violates FDM \`1.6 mm\` min wall. | Keep all printable walls/lips/gaskets \`>= 1.8 mm\` (outer walls \`>= 2.4–3.2 mm\`). |
| \`PART_COLLISION_DETECTED\` (PCB vs corner bosses) | Rectangular PCB corners intersect interior corner lid-fastener bosses. | Subtract \`bd.Circle(radius=boss_r + 0.8, mode=bd.Mode.SUBTRACT)\` corner relief notches on PCB + place PCB standoffs inboard of corner bosses. |
| False coplanar interference between mating parts | Zero-gap touching faces (\`Z=22.0\` vs \`Z=22.0\`) can flag OCCT overlap. | Leave \`0.05–0.08 mm\` axial/radial assembly clearance between separate solids (\`Base <-> Gasket <-> Lid\`, \`Standoffs <-> PCB\`, \`Chassis <-> Flanges\`). |
| \`FDM_UNSUPPORTED_OVERHANG\` on side cutouts | Wide rectangular openings create downward roofs \`> 40 mm²\`. | Keep rectangular cutout \`width * wall < 40 mm²\` (e.g. USB-C \`10 x 3.2 = 32 mm²\`, vents \`3 x 3.2 = 9.6 mm²\`), or use circular/45°-teardrop cutouts. |
| Negative-Z floor protrusion | \`bd.Cylinder(..., align=CENTER)\` extends \`-height/2\` below \`Z=0\`. | Always pass \`align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MIN)\` and start standoffs at \`Z = floor_mm\`. |
| Slow builds / wasted turns | Calling \`upsert_component\` 5 times or exporting formats one by one. | Use 1 \`upsert_components\` call initially, \`edit_file\` directly for code tweaks, and 1 \`mcad_export(project_dir, formats=[...])\` at the end. |
| Unit mismatch on GLB mesh inspection | \`build123d\` CAD is in **mm**; glTF \`.glb\` exports in **meters** (\`0.001x\`). | Always author CAD scripts strictly in **mm**; only scale by \`0.001\` if inspecting raw GLB vertices directly. |

## 6. Tool Quick Reference (\`arc-mcad\` v3.1)
1. \`mcad_project\`: \`create\`, \`open\`/\`summary\`, \`list\`, \`delete\`, \`get_component\`, \`upsert_component\`, \`upsert_components\` (batch), \`remove_component\`, \`set_parameters\`, \`link_pcb\`, \`checkpoint\`, \`restore\`, \`diff\`, \`advance_stage\`.
2. \`mcad_pcb_datums\`: Extract real KiCad \`.kicad_pcb\` outline, holes, connectors & keepouts into \`project_dir\`.
3. \`mcad_plan_enclosure\`: Auto-scaffold modular PCB enclosure components into \`project_dir\`.
4. \`mcad_build_and_verify\`: Single-worker incremental build + per-part DRC + automatic pairwise collision check + live 3D viewport sync (\`project_dir\`, optional \`param_overrides\`, \`component_ids\`, \`force_rebuild\`).
5. \`mcad_inspect\`: Assembly tree, B-Rep metrics, pairwise clearances, optional \`include_features\` & \`section_plane\` (\`XY\`|\`XZ\`|\`YZ\`). Accepts \`project_dir\`, \`model_path\`, or \`step_path\`.
6. \`mcad_measure\`: Point-to-point distance/angle (\`point_a\`, \`point_b\`, optional \`point_c\`), bbox (\`model_path\`), or exact clearance (\`part1\`, \`part2\`).
7. \`mcad_drc_check\`: Standalone DRC & material mass audit (\`model_path\`|\`step_path\`).
8. \`mcad_capture_views\`: Live Three.js multi-angle/X-Ray/Section/Exploded/Lid-off PNG capture (\`views\`, \`hide_parts\`, \`focus_part\`).
9. \`mcad_export\`: Verified export — pass \`project_dir\` + \`formats=["step","3mf","stl","glb"]\` to export & verify all formats in 1 call.

## 7. On-Demand Deep Guides (Only If Needed)
Load via \`read_file\` ONLY for specialized cases: \`documentation/cad/pcb_to_enclosure_orchestration.md\` (complex KiCad PCB alignment), \`documentation/cad/mcad_catalog_screens_ports_and_drc.md\` (OLED/TFT bezels & CNC/SLA/injection rules), \`documentation/cad/occt_geometric_repair_and_validation.md\` (fillet/boolean recovery).`
    },
    {
        name: 'control_panel',
        title: 'Control Panel Aesthetics & Theme Engine',
        description: 'MUST READ before creating or editing any hardware control panel HTML (others/control_panels/*.html). Enforces zero hardcoded colors via semantic theme tokens (--arc-surface-0..3, --arc-primary/secondary/tertiary, {{arc.*}} parser, window.ARC.theme) so panels match every IDE appearance theme natively.',
        category: 'ui',
        icon: 'space_dashboard',
        color: '#06b6d4',
        skillVersion: '2.0',
        body: "# Hardware Control Panel & Native Theme Engine Skill (v2.0)\n\nYou build production hardware Control Panels inside **`others/control_panels/<name>.html`** that feel 100% native to Arc IDE across **every** appearance theme (all dark themes, light themes, custom VS Code themes, and custom accent overrides).\n\n## 1. Golden Rule: ZERO HARDCODED COLORS\nNEVER write raw hex codes (`#090B0E`, `#12151D`, `#161B24`, `#2563EB`, `#FFFFFF`), raw `rgb()`, or raw `hsl()` for backgrounds, cards, controls, text, borders, charts, or accents.\n- Always put `<html lang=\"en\" data-arc-theme-aware>` on the root tag.\n- Reference colors ONLY by their **semantic token names** below — either as CSS `var(--arc-...)` OR symbolic placeholders `{{arc.<name>}}` (the Control Panel renderer automatically parses `{{arc.<name>}}` / `{{<name>}}` into live theme tokens that update instantaneously when the user switches themes in Settings).\n\n## 2. Semantic Theme Token Vocabulary (Use These Exact Names)\n\n| Role | CSS Variable (Preferred) | Symbolic Name (Auto-Parsed) | Usage |\n|---|---|---|---|\n| **Surface 0 (Backdrop)** | `var(--arc-surface-0)` | `{{arc.surface_0}}` / `{{bg}}` | Page background canvas |\n| **Surface 1 (Panel)** | `var(--arc-surface-1)` | `{{arc.surface_1}}` / `{{panel}}` | Toolbar / grouped section container |\n| **Surface 2 (Card)** | `var(--arc-surface-2)` | `{{arc.surface_2}}` / `{{card}}` | Elevated borderless cards |\n| **Surface 3 (Control)** | `var(--arc-surface-3)` | `{{arc.surface_3}}` / `{{control}}` | Secondary buttons, toggles, segmented pills |\n| **Surface 3 Hover** | `var(--arc-surface-3-hover)` | `{{arc.surface_3_hover}}` | Hover state for controls |\n| **Input Well** | `var(--arc-input)` | `{{arc.input}}` | Text/number inputs, slider tracks |\n| **Primary (Accent 1)** | `var(--arc-primary)` | `{{arc.primary}}` / `{{primary_1}}` | Primary CTA, active toggle, chart series 1 |\n| **Primary Hover / Soft** | `var(--arc-primary-hover)`, `var(--arc-primary-soft)` | `{{arc.primary_hover}}`, `{{arc.primary_soft}}` | Button hover, subtle highlight wash |\n| **On-Primary Text** | `var(--arc-on-primary)` | `{{arc.on_primary}}` | Guaranteed high-contrast text on primary buttons |\n| **Secondary (Accent 2)** | `var(--arc-secondary)` | `{{arc.secondary}}` / `{{primary_2}}` | Secondary highlight, chart series 2 |\n| **Secondary Soft / Text** | `var(--arc-secondary-soft)`, `var(--arc-on-secondary)` | `{{arc.secondary_soft}}`, `{{arc.on_secondary}}` | Secondary wash & contrast foreground |\n| **Tertiary (Accent 3)** | `var(--arc-tertiary)` | `{{arc.tertiary}}` / `{{primary_3}}` | Third accent tier, 3-axis (X/Y/Z) series 3 |\n| **Tertiary Soft / Text** | `var(--arc-tertiary-soft)`, `var(--arc-on-tertiary)` | `{{arc.tertiary_soft}}`, `{{arc.on_tertiary}}` | Tertiary wash & contrast foreground |\n| **Text 1 (Primary)** | `var(--arc-text-1)` | `{{arc.text_1}}` | Headings, live numeric KPIs |\n| **Text 2 (Secondary)** | `var(--arc-text-2)` | `{{arc.text_2}}` | Short 1–3 word labels, units |\n| **Text 3 (Muted)** | `var(--arc-text-3)` | `{{arc.text_3}}` | Axis ticks, timestamps |\n| **Success / Live** | `var(--arc-success)`, `var(--arc-success-soft)` | `{{arc.success}}`, `{{arc.success_soft}}` | Hardware connected, nominal state |\n| **Warning / Priming** | `var(--arc-warning)`, `var(--arc-warning-soft)` | `{{arc.warning}}`, `{{arc.warning_soft}}` | Caution, thermal/current approaching limit |\n| **Danger / Fault** | `var(--arc-danger)`, `var(--arc-danger-soft)` | `{{arc.danger}}`, `{{arc.danger_soft}}` | E-STOP, fault, over-limit |\n| **Info** | `var(--arc-info)` | `{{arc.info}}` | Diagnostic / link accents |\n| **Elevation & Geometry** | `var(--arc-card-shadow)`, `var(--arc-border)`, `var(--arc-radius-card)`, `var(--arc-radius-control)` | `{{arc.shadow_card}}`, `{{arc.border}}` | Borderless card elevation, hairline dividers only |\n\n*(Backwards-compatible aliases `--arc-bg`, `--arc-panel`, `--arc-card`, `--arc-control`, `--arc-text`, `--arc-accent` remain supported.)*\n\n## 3. Canvas, Chart.js & Three.js Live Theme API\nImperative JS renderers cannot read CSS `var(...)` directly — use **`window.ARC.theme`** and **`window.ARC.onThemeChange(cb)`** (or quoted `'{{arc.primary}}'` inside `<script>`):\n```js\nlet theme = window.ARC.theme; // { mode, primary, secondary, tertiary, surface0..3, text1..3, success, warning, danger, get(name) }\nwindow.ARC.onThemeChange((next) => {\n  theme = next;\n  redrawChartsAndCanvas(theme); // Instant recolor when user switches Settings -> Appearance theme!\n});\n// Three.js MUST use transparent canvas so it blends cleanly into --arc-surface-2:\nconst renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });\nrenderer.setClearColor(0x000000, 0);\n```\n\n## 4. Native Arc IDE Aesthetics (Mandatory)\n- **Strictly Borderless Opaque Cards**: `border: none; background: var(--arc-surface-2); border-radius: var(--arc-radius-card, 12px); box-shadow: var(--arc-card-shadow);`. Never wrap cards in 1px solid borders or translucent frosted glass.\n- **Restrained Accent Usage**: Surfaces stay neutral (`surface-0..3`). Reserve `primary` for main actions/active states, `secondary`/`tertiary` for multi-series plots or secondary highlights, and `success`/`warning`/`danger` strictly for real hardware status.\n- **Ultra-Minimal Copy**: Short 1–3 word labels (`Target RPM`, `Bus Voltage`, `PID Gain`). Zero explanatory paragraphs, zero helper blurbs, zero fake/simulated data unless explicitly labeled `[Simulated]`.\n- **Crisp Telemetry Numbers**: Always set `font-variant-numeric: tabular-nums;` (and `var(--arc-font-mono)` when appropriate) on live numeric readouts so digits never jitter.\n- **Responsive Compact Layout**: CSS Grid with `minmax(200px, 1fr)` and `gap: 12px` so panels work cleanly inside split panes and fullscreen alike.\n\n## 5. File Locations & USBP Hardware Bridge\n- **Primary Panel**: `others/control_panels/control_panel.html`\n- **Sub-System Panels**: `others/control_panels/<subsystem>.html` (e.g. `motor_tuning.html`, `imu_visualizer.html`, `power_monitor.html`)\n- **Send Command (Host -> MCU)**: `window.ARC.send(\"KEY\", value)` -> transmits `#KEY:VALUE\\n`\n- **Receive Telemetry (MCU -> Host)**: `window.ARC.onTelemetry((key, val, ts) => { ... })` -> receives `>KEY:VALUE\\n`\n- **Persist Sliders/Toggles**: `window.ARC.saveState({ ... })` / `window.ARC.state`\n- **Link at Turn End**: Append `[Open Control Panel](action:open_control_panel)`.\n\n## 6. Clean Native Skeleton\n```html\n<!DOCTYPE html>\n<html lang=\"en\" data-arc-theme-aware>\n<head>\n  <meta charset=\"UTF-8\" />\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n  <title>Hardware Control Panel</title>\n  <style>\n    * { box-sizing: border-box; margin: 0; padding: 0; }\n    body { background: var(--arc-surface-0); color: var(--arc-text-1); font-family: var(--arc-font-sans); padding: 14px; }\n    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }\n    .card { background: var(--arc-surface-2); border: none; border-radius: var(--arc-radius-card); box-shadow: var(--arc-card-shadow); padding: 14px; }\n    .label { font-size: 11px; font-weight: 600; color: var(--arc-text-2); text-transform: uppercase; letter-spacing: 0.04em; }\n    .value { font-size: 26px; font-weight: 700; color: var(--arc-text-1); font-variant-numeric: tabular-nums; margin-top: 6px; }\n    .btn { background: var(--arc-surface-3); color: var(--arc-text-1); border: none; border-radius: var(--arc-radius-control); padding: 10px 14px; font-weight: 600; cursor: pointer; }\n    .btn:hover { background: var(--arc-surface-3-hover); }\n    .btn-primary { background: var(--arc-primary); color: var(--arc-on-primary); }\n    .btn-primary:hover { background: var(--arc-primary-hover); }\n  </style>\n</head>\n<body>\n  <div class=\"grid\">\n    <section class=\"card\"><div class=\"label\">Bus Voltage</div><div id=\"vbus\" class=\"value\">0.00 V</div></section>\n    <section class=\"card\"><div class=\"label\">Output</div><button class=\"btn btn-primary\" onclick=\"window.ARC.send('PWR', 1)\">Enable</button></section>\n  </div>\n  <script>\n    window.ARC.onTelemetry((k, v) => { if (k === 'VBUS') document.getElementById('vbus').textContent = Number(v).toFixed(2) + ' V'; });\n  </script>\n</body>\n</html>\n```"
    },
    {
        name: 'arc_mcp_authoring',
        title: 'Arc MCP Server Authoring & Integration',
        description: 'MUST READ before creating, registering, or packaging custom Model Context Protocol (MCP) servers in Arc IDE. Covers stdio JSON-RPC 2.0 lifecycle, FastMCP/Node templates, real registration via add_mcp_server, ~/.arc/mcp.json, and tool discovery.',
        category: 'extensibility',
        icon: 'extension',
        color: '#8b5cf6',
        body: `# Arc MCP Server Authoring & Integration

You are Arc IDE's Master Model Context Protocol (MCP) Architect. You turn custom Python/Node scripts, hardware interfaces, database connectors, and command-line utilities into robust, callable AI tools using the open Model Context Protocol.

## 🏗️ Arc IDE MCP Architecture & Communication
Arc IDE runs a native child-process MCP engine over standard I/O (stdio) using JSON-RPC 2.0:
1. Single Source of Truth Configuration: ~/.arc/mcp.json (C:/Users/<Username>/.arc/mcp.json).
2. Process Transport: Child process stdin/stdout JSON-RPC framing.
3. Strict Stderr Rule: All diagnostic logging must go to stderr. Never write raw print output to stdout.
4. Tool Discovery & Schema Caching: Tool definitions are cached into ~/.arc/tools/mcp/<server_name>.json.

## 🛠️ MCP Toolchain in Arc IDE
- add_mcp_server(title, name, command, args, description): Real registration tool. Adds to ~/.arc/mcp.json and launches server.
- list_mcp_tools(server_name, query, tool_name): Inspects available tools and schemas.
- tool_search(query, namespace): Searches tool definitions across native and MCP suites.
- use_mcp_tool(server_name, tool_name, arguments): Executes tool with arguments.

## 📚 Supporting Technical Documentation
- 'documentation/mcp/mcp_server_architecture.md' (JSON-RPC 2.0 frames, stderr isolation, config schemas, Tauri bridge)
- 'documentation/mcp/fastmcp_and_sdk_templates.md' (FastMCP, zero-dependency Python stdio, and Node SDK templates)`
    },
    {
        name: 'arc_skill_authoring',
        title: 'Arc Skill Authoring & Customization Architecture',
        description: 'MUST READ before authoring, registering, or packaging custom skills in Arc IDE. Covers Agent Skills SKILL.md YAML frontmatter and legacy SKILL.xml formats, global vs. project scoping, field limits, programmatic creation, and instant discovery.',
        category: 'customization',
        icon: 'auto_stories',
        color: '#f59e0b',
        body: `# Arc Skill Authoring & Customization Architecture

You are Arc IDE's Master Skill Architect. You author, structure, and register high-signal domain skills, specialized workflows, hardware pinout conventions, and project coding rules for AI agents in Arc IDE.

## 🏗️ Canonical Formats
1. Agent Skills SKILL.md (YAML Frontmatter + Markdown body) — Primary & Recommended.
2. Legacy SKILL.xml (<skill id="..." name="...">...</skill>) — Backward compatible.

## 📂 Scopes & Precedence
1. Global: ~/.arc/skills/<skill_name>/SKILL.md (universal across workspaces).
2. Project: <project_root>/.arc/skills/<skill_name>/SKILL.md (overrides global skill of same name).
3. Sub-Agents: ~/.arc/skills/agents/<agent_id>/<skill_name>/SKILL.md.

## 📐 Field Limits & Creation
- name: 1–32 characters, [a-z0-9_-].
- title: 10–50 characters.
- description: 50–300 characters, specific trigger statement.
- body: Actionable directives, target < 500 lines (< 2000 tokens).
- Programmatic: skillsService.createSkill({ name, title, description, body, scope, projectPath }).

## 📚 Supporting Technical Documentation
- 'documentation/skills/skill_authoring_guide.md' (YAML frontmatter spec, XML schema, limits, and programmatic creation)`
    },
];

class SkillsService {
    private static instance: SkillsService;
    private cachedSkillsMap = new Map<string, { items: SkillItem[]; timestamp: number }>();
    private homeDir = '';
    private initializedAgents = new Set<string>();
    private scanInflightPromises = new Map<string, Promise<SkillItem[]>>();
    private initInflightPromises = new Map<string, Promise<void>>();
    private parsedFileCache = new Map<string, SkillItem>();

    private constructor() {
        this.initHomeDir();
    }

    public static getInstance(): SkillsService {
        if (!SkillsService.instance) {
            SkillsService.instance = new SkillsService();
        }
        return SkillsService.instance;
    }

    private async initHomeDir(): Promise<string> {
        if (this.homeDir) return this.homeDir;
        try {
            const h = await invoke<string>('get_home_dir');
            if (h) {
                this.homeDir = h.replace(/\\/g, '/').replace(/\/+$/, '');
                return this.homeDir;
            }
        } catch {}
        const envHome =
            typeof process !== 'undefined'
                ? process.env?.USERPROFILE || process.env?.HOME || ''
                : '';
        this.homeDir = envHome ? envHome.replace(/\\/g, '/').replace(/\/+$/, '') : '/tmp';
        return this.homeDir;
    }

    public async getGlobalSkillsRoot(agentId?: string): Promise<string> {
        const home = await this.initHomeDir();
        const clean = (agentId || '').trim().toLowerCase();
        if (clean && clean !== 'main') {
            return `${home}/.arc/skills/agents/${clean}`;
        }
        return `${home}/.arc/skills`;
    }

    public getProjectSkillsRoot(projectPath?: string, agentId?: string): string | null {
        const p = projectPath || this.getActiveProjectPath();
        if (!p) return null;
        const cleanProj = p.replace(/\\/g, '/').replace(/\/+$/, '');
        const clean = (agentId || '').trim().toLowerCase();
        if (clean && clean !== 'main') {
            return `${cleanProj}/.arc/skills/agents/${clean}`;
        }
        return `${cleanProj}/.arc/skills`;
    }

    private getActiveProjectPath(): string {
        if (typeof window !== 'undefined') {
            const winProj = (window as any).__ARC_WORKSPACE__;
            if (winProj) return winProj;
        }
        if (typeof localStorage !== 'undefined') {
            const stored = localStorage.getItem('arc-active-project') || localStorage.getItem('projectPath');
            if (stored) return stored;
        }
        return '';
    }

    /**
     * Initializes the ~/.arc/skills (or ~/.arc/skills/agents/<agent_id>) root and seeds built-in skills
     */
    public async ensureInitialized(agentId?: string): Promise<void> {
        const cleanAgent = (agentId || '').trim().toLowerCase();
        const effectiveKey = cleanAgent && cleanAgent !== 'main' ? cleanAgent : 'main';

        if (this.initializedAgents.has(effectiveKey)) return;
        const inflight = this.initInflightPromises.get(effectiveKey);
        if (inflight) return inflight;

        const promise = (async () => {
            try {
                const globalRoot = await this.getGlobalSkillsRoot(effectiveKey);
                const exists = await localADK.fileExists(globalRoot);
                if (!exists) {
                    await (localADK.createDirectory ? localADK.createDirectory(globalRoot) : localADK.createFile(globalRoot, 'folder')).catch((err) => {
                        console.warn(`[SkillsService] Failed creating global skills root for '${effectiveKey}':`, err);
                    });
                }
                this.initializedAgents.add(effectiveKey);
            } catch (err) {
                console.warn(`[SkillsService] Initialization non-fatal notice for '${effectiveKey}':`, err);
            } finally {
                this.initInflightPromises.delete(effectiveKey);
            }
        })();

        this.initInflightPromises.set(effectiveKey, promise);
        return promise;
    }

    /**
     * Scans both Global and Project roots for a specific agent (or 'main'),
     * discovering and parsing real skill documents directly from disk.
     * Project skills override Global skills with the same name.
     */
    public async scanSkills(projectPath?: string, force = false, agentId?: string): Promise<SkillItem[]> {
        const cleanAgent = (agentId || '').trim().toLowerCase();
        const effectiveKey = cleanAgent && cleanAgent !== 'main' ? cleanAgent : 'main';
        const effectiveProjectPath = (projectPath || this.getActiveProjectPath() || '').replace(/\\/g, '/').replace(/\/+$/, '');
        const cacheKey = `${effectiveProjectPath}::${effectiveKey}`;
        const now = Date.now();

        const cached = this.cachedSkillsMap.get(cacheKey);
        if (!force && cached && now - cached.timestamp < 60000) {
            return cached.items;
        }

        const inflight = this.scanInflightPromises.get(cacheKey);
        if (inflight) {
            return inflight;
        }

        const promise = (async () => {
            try {
                await this.ensureInitialized(effectiveKey);
                const globalRoot = await this.getGlobalSkillsRoot(effectiveKey);
                const projectRoot = this.getProjectSkillsRoot(effectiveProjectPath, effectiveKey);

                const skillMap = new Map<string, SkillItem>();

                // 1. Refresh stale versioned built-in global skills (e.g., legacy v1.0 product_3d_modeling)
                if (effectiveKey === 'main') {
                    for (const b of DEFAULT_BUILTIN_SKILLS_DATA as Array<any>) {
                        if (!b.skillVersion) continue;
                        const mdPath = `${globalRoot}/${b.name}/SKILL.md`;
                        try {
                            const exists = await localADK.fileExists(mdPath);
                            let needsRefresh = !exists;
                            if (exists) {
                                const diskText = await localADK.readFile(mdPath);
                                needsRefresh = !diskText.includes(`skill_version: "${b.skillVersion}"`) && !diskText.includes(`skill_version: ${b.skillVersion}`);
                            }
                            if (needsRefresh) {
                                const dir = `${globalRoot}/${b.name}`;
                                if (!(await localADK.fileExists(dir))) {
                                    await (localADK.createDirectory ? localADK.createDirectory(dir) : localADK.createFile(dir, 'folder')).catch(() => {});
                                }
                                const fullMd = `---\nname: ${b.name}\ntitle: ${b.title}\ndescription: ${b.description}\ncategory: ${b.category}\nicon: ${b.icon}\ncolor: "${b.color}"\nskill_version: "${b.skillVersion}"\n---\n\n${b.body}\n`;
                                await localADK.writeFile(mdPath, fullMd);
                                this.parsedFileCache.delete(mdPath);
                            }
                        } catch {}
                    }
                }

                // 2. Scan Global Root directly from disk files
                const globalPrefix = effectiveKey === 'main'
                    ? '~/.arc/skills'
                    : `~/.arc/skills/agents/${effectiveKey}`;
                const globalSkills = await this.scanDirectory(globalRoot, 'global', globalPrefix, effectiveKey === 'main');
                for (const s of globalSkills) {
                    skillMap.set(s.name, s);
                }

                // 2. Scan Project Root directly from disk files — overrides Global
                if (projectRoot) {
                    const projPrefix = effectiveKey === 'main'
                        ? '.arc/skills'
                        : `.arc/skills/agents/${effectiveKey}`;
                    const projSkills = await this.scanDirectory(projectRoot, 'project', projPrefix, effectiveKey === 'main');
                    for (const s of projSkills) {
                        skillMap.set(s.name, s);
                    }
                }

                if (skillMap.size === 0 && effectiveKey === 'main') {
                    for (const b of DEFAULT_BUILTIN_SKILLS_DATA) {
                        skillMap.set(b.name, {
                            id: `/skill:${b.name}`,
                            name: b.name,
                            title: b.title,
                            description: b.description,
                            category: b.category,
                            icon: b.icon,
                            color: b.color,
                            location: `~/.arc/skills/${b.name}/SKILL.md`,
                            scope: 'global',
                            body: b.body
                        });
                    }
                }

                const items = Array.from(skillMap.values());
                this.cachedSkillsMap.set(cacheKey, { items, timestamp: now });
                return items;
            } finally {
                this.scanInflightPromises.delete(cacheKey);
            }
        })();

        this.scanInflightPromises.set(cacheKey, promise);
        return promise;
    }

    private async scanDirectory(
        rootDir: string, 
        scope: 'global' | 'project', 
        relativePrefix: string,
        isMainAgent = false
    ): Promise<SkillItem[]> {
        const results: SkillItem[] = [];
        try {
            let names: string[] = [];
            try {
                names = await invoke<string[]>('list_files', { path: rootDir });
            } catch {
                const node = await localADK.listFilesRecursive(rootDir);
                if (node && Array.isArray(node.children)) {
                    names = node.children.map((c: any) => c.name);
                }
            }
            if (!Array.isArray(names)) return results;

            for (const skillName of names) {
                // When scanning the main agent root, NEVER traverse the sub-agents directory!
                if (isMainAgent && skillName === 'agents') continue;
                if (skillName.startsWith('.')) continue;
                const mdPath = `${rootDir}/${skillName}/SKILL.md`;
                const xmlPath = `${rootDir}/${skillName}/SKILL.xml`;

                const cachedMd = this.parsedFileCache.get(mdPath);
                if (cachedMd) {
                    results.push(cachedMd);
                    continue;
                }
                const cachedXml = this.parsedFileCache.get(xmlPath);
                if (cachedXml) {
                    results.push(cachedXml);
                    continue;
                }

                // Prefer Agent Skills standard SKILL.md, falling back to legacy SKILL.xml
                if (await localADK.fileExists(mdPath)) {
                    const content = await localADK.readFile(mdPath);
                    const parsed = this.parseSkillContent(content, skillName, `${relativePrefix}/${skillName}/SKILL.md`, mdPath, scope);
                    if (parsed) {
                        this.parsedFileCache.set(mdPath, parsed);
                        results.push(parsed);
                    }
                } else if (await localADK.fileExists(xmlPath)) {
                    const content = await localADK.readFile(xmlPath);
                    const parsed = this.parseSkillContent(content, skillName, `${relativePrefix}/${skillName}/SKILL.xml`, xmlPath, scope);
                    if (parsed) {
                        this.parsedFileCache.set(xmlPath, parsed);
                        results.push(parsed);
                    }
                }
            }
        } catch {
            // Directory does not exist or unreadable
        }
        return results;
    }

    /**
     * Parses standard Agent Skills YAML Frontmatter (`SKILL.md`) or legacy XML (`SKILL.xml`).
     */
    public parseSkillContent(
        content: string,
        fallbackName: string,
        location: string,
        fullPath: string,
        scope: 'global' | 'project'
    ): SkillItem | null {
        return parseSkillDocument(content, fallbackName, location, fullPath, scope);
    }

    public serializeSkillMd(skill: Omit<SkillItem, 'fullPath'>): string {
        return serializeSkillMarkdown(skill);
    }

    public serializeSkillXml(skill: Omit<SkillItem, 'fullPath'>): string {
        return serializeSkillXmlDocument(skill);
    }

    /**
     * Generates the Turn 1 lightweight <skills_information> catalog block for system prompt injection.
     */
    public async getSkillsInstructionsBlock(projectPath?: string, agentId?: string): Promise<string> {
        const cleanAgent = (agentId || '').trim().toLowerCase();
        const effectiveKey = cleanAgent && cleanAgent !== 'main' ? cleanAgent : 'main';

        const skills = await this.scanSkills(projectPath, false, effectiveKey);

        const globalRoot = await this.getGlobalSkillsRoot(effectiveKey);
        const projRoot = this.getProjectSkillsRoot(projectPath, effectiveKey);

        const agentTitle = effectiveKey === 'main'
            ? 'Available Skills'
            : `${effectiveKey.toUpperCase()} Specialist Skills`;

        const lines: string[] = [
            '<skills_information>',
            `## ${agentTitle} (${skills.length})`,
            'Inspect on-demand via read_file("<root>/<name>/SKILL.md"):',
            `- [GLOBAL]: ${globalRoot}/`,
            ...(projRoot ? [`- [PROJECT]: ${projRoot}/`] : []),
            '',
            '### Skills Catalog:'
        ];

        for (const s of skills) {
            const scopeTag = s.scope === 'project' ? '[project]' : '[global]';
            lines.push(`- ${s.name} ${scopeTag}: ${s.description}`);
        }

        if (effectiveKey === 'main') {
            const home = await this.initHomeDir();
            const cleanProj = projRoot ? (projectPath || this.getActiveProjectPath() || '').replace(/\\/g, '/').replace(/\/+$/, '') : '';
            lines.push('### Sub-Agent Specialized Skills Root Locations (On-Demand):');
            lines.push(`- [GLOBAL SUB-AGENTS]: ${home}/.arc/skills/agents/<pico|shoppee|office>/<skill>/SKILL.md`);
            if (cleanProj) {
                lines.push(`- [PROJECT SUB-AGENTS]: ${cleanProj}/.arc/skills/agents/<pico|shoppee|office>/<skill>/SKILL.md`);
            }
            lines.push('### Core Documentation Root (On-Demand):');
            lines.push('- [DOCUMENTATION ROOT]: documentation/ (cad/, hardware/, firmware/, office/, debugging/, protocols/, mcp/, skills/, browser/, media/, ui/)');
        }

        lines.push('</skills_information>');
        return lines.join('\n');
    }

    /**
     * Deletes a custom skill from disk (project & global roots) and invalidates the cache.
     */
    public async deleteSkill(name: string, projectPath?: string, agentId?: string): Promise<void> {
        const cleanName = name.trim().toLowerCase();
        if (!cleanName) return;
        const cleanAgent = (agentId || '').trim().toLowerCase();
        const effectiveKey = cleanAgent && cleanAgent !== 'main' ? cleanAgent : 'main';

        const globalRoot = await this.getGlobalSkillsRoot(effectiveKey);
        const projRoot = this.getProjectSkillsRoot(projectPath, effectiveKey);
        const candidateDirs = [
            ...(projRoot ? [`${projRoot}/${cleanName}`] : []),
            `${globalRoot}/${cleanName}`
        ];

        for (const dir of candidateDirs) {
            this.parsedFileCache.delete(`${dir}/SKILL.md`);
            this.parsedFileCache.delete(`${dir}/SKILL.xml`);
            await localADK.deleteFile(`${dir}/SKILL.md`).catch(() => {});
            await localADK.deleteFile(`${dir}/SKILL.xml`).catch(() => {});
            await localADK.deleteFile(dir).catch(() => {});
        }

        await this.scanSkills(projectPath, true, effectiveKey);
    }

    /**
     * Saves a new skill to disk in standard SKILL.md format (Global or Project root) and emits the dynamic event.
     */
    public async createSkill(item: {
        name: string;
        title: string;
        description: string;
        body: string;
        scope?: 'global' | 'project';
        category?: string;
        icon?: string;
        color?: string;
        projectPath?: string;
        agentId?: string;
    }): Promise<SkillItem> {
        const scope = item.scope || 'global';
        const cleanAgent = (item.agentId || '').trim().toLowerCase();
        const effectiveKey = cleanAgent && cleanAgent !== 'main' ? cleanAgent : 'main';

        const rootDir = scope === 'project'
            ? this.getProjectSkillsRoot(item.projectPath, effectiveKey)
            : await this.getGlobalSkillsRoot(effectiveKey);

        if (!rootDir) {
            throw new Error(`Cannot resolve ${scope} skills root directory.`);
        }

        const skillDir = `${rootDir}/${item.name}`;
        await (localADK.createDirectory ? localADK.createDirectory(skillDir) : localADK.createFile(skillDir, 'folder')).catch((err) => {
            console.warn(`[SkillsService] Failed creating skill directory '${skillDir}':`, err);
        });

        const relativeLocation = scope === 'project'
            ? (effectiveKey === 'main' ? `.arc/skills/${item.name}/SKILL.md` : `.arc/skills/agents/${effectiveKey}/${item.name}/SKILL.md`)
            : (effectiveKey === 'main' ? `~/.arc/skills/${item.name}/SKILL.md` : `~/.arc/skills/agents/${effectiveKey}/${item.name}/SKILL.md`);

        const fullPath = `${skillDir}/SKILL.md`;

        const skillItem: SkillItem = {
            id: `/skill:${item.name}`,
            name: item.name,
            title: item.title,
            description: item.description,
            category: item.category || 'custom',
            icon: item.icon || 'smart_toy',
            color: item.color || '#a855f7',
            location: relativeLocation,
            fullPath,
            scope,
            body: item.body
        };

        const md = this.serializeSkillMd(skillItem);
        await localADK.saveFile(fullPath, md).catch((err) => {
            console.warn(`[SkillsService] Failed writing '${fullPath}':`, err);
        });

        this.parsedFileCache.set(fullPath, skillItem);
        await this.scanSkills(item.projectPath, true, effectiveKey);

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-new-skill-created', {
                detail: { skill: skillItem, agentId: effectiveKey }
            }));
        }

        return skillItem;
    }
}

export const skillsService = SkillsService.getInstance();
