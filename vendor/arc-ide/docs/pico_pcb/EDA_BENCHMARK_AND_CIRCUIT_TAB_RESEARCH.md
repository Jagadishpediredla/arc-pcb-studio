# Competitive EDA Benchmark & Circuit Tab Research

Benchmark synthesis across commercial, open-source, and AI-native PCB/EDA systems to guide ARC IDE's native Rust placement engine (`src-tauri/src/pcb/`) and Circuit Tab workspace (`src/components/ecad/`).

---

## 1. Systems Analyzed

| Platform | Category | Architecture | Key Innovations Adopted / Benchmarked |
| :--- | :--- | :--- | :--- |
| **Altium Designer / Altium 365** | Commercial Pro EDA | Unified Schematic/PCB/3D DB + Web Viewer | **Rooms** (functional block boundaries & multi-channel replication), **Split View live cross-probing**, `AA` Align/Distribute, 2D/3D clearance ruler, interactive BOM tab, Selection Filters. |
| **KiCad 8 / 9** | Open-Source Standard | Native C++ S-Expr + GAL Canvas + Raytraced 3D | Unified Properties Panel, **High-Contrast / Dim mode**, **1-click Layer Presets** (`Ctrl+Tab`), Net Inspector color overrides, Zone Manager, ray-traced PBR 3D viewer. |
| **HeyPCB** (`heypcb.ai`, `@heypcb/mcp`) | AI-Native PCB + MCP | Cloud/Local MCP + Web 2D/Sch/3D Editor | Inspected live screenshots (`board-pcb.png`, `board-schematic.png`, `board-3d.png`): crisp **pad pin-number + net-name labels rendered inside pads**, live `Airwires` counter, live `Board W×H` readout, `mm/mil` toggle, split view button, clean equal-pitch LED/decap rows (`D1–D4` + `C2–C5`), `fixWith` actionable diagnostics. |
| **Copper** (`claynicholson/copper-kicad-mcp`) | Open-Source AI-KiCad MCP | Local Python MCP + KiCad IPC/CLI | **`BOARD_ELEGANCE.md` 0–100 rubric** (9 weighted sub-scores with hard DRC/overlap gate at 49 + `worst[]` hints), **symmetric corner mounting-hole seating** (`holes.py`), **4+ identical-part array alignment** (`arrays.py`), `SCHEMATIC_STYLE.md` Blink Test & left-to-right flow, deterministic guided router (`pcb_route_guided`). |
| **Copperhead** (`copperheadhq/copperhead`) | Open-Source Hardware Agent | Local CLI on native KiCad S-Expr repos | Verification-first ERC/DRC gate loop; persistent engineering docs (`DECISIONS.md`, `LAYOUT.md`) kept synced with repo artifacts. |
| **OpenPCB** (`OpenPCB-app/OpenPCB`) | Open-Source Local Desktop EDA | Electron/TS + SQLite + Command Patches | Unified Schematic/PCB/3D/BOM single-window workspace, **1.27 mm schematic / 0.25 mm PCB default grids**, **magnetic pad/vertex snap ruler** (`measure-snap.ts`), MST ratsnest, `DesignerBomView`, multi-candidate autolayout preview cards. |
| **KiCanvas** (`theacodes/kicanvas`) | Open-Source Web Renderer | Vanilla TS + WebGL/Canvas2D S-Expr | Zero-install interactive KiCad viewer, crisp layer color themes, instant net/symbol cross-highlighting. |
| **InteractiveHtmlBom** (`openscopeproject`) | Open-Source BOM Viewer | Standalone Interactive HTML/Canvas | **Grouped BOM table (`Value + Footprint`)** where clicking a group highlights all matching footprints simultaneously on the PCB for inspection and assembly. |
| **PcbDraw** (`yaqwsx/PcbDraw`) | Open-Source 2D Photoreal Renderer | KiCad → Realistic Soldermask SVG | Visual benchmark (`promo_pcbdraw.png`): realistic matte soldermask + embossed copper traces + ENIG gold pads + clean non-overlapping silkscreen + collinear switch/LED/resistor rows. |
| **tscircuit / atopile / Flux.ai** | HaC & Collaborative Cloud EDA | TS/React Circuit JSON / `.ato` / Graph DB | Modular reusable circuit blocks, customizable workspace tabs (BOM, Nets, Components), live supply-chain BOM, programmatic layout assertions. |

---

## 2. Visual Audit Findings (HeyPCB & KiCad / PcbDraw Screenshots)

Inspecting actual HeyPCB 2D PCB, Schematic, and 3D screenshots alongside KiCad 2D and PcbDraw renders revealed exact visual differentiators:
1. **Pad Net-Name & Pin-Number Clarity**: Rendering pin numbers and net names (`1 5V`, `2 GND`, `3 SCK`) cleanly inside pads when zoomed in makes dense routing and placement reviews immediately readable without hunting in side panels.
2. **Equal-Pitch Repeated Component Arrays**: Production and HeyPCB layouts place repeated functional elements (e.g., 4× WS2812B LEDs `D1–D4`, switches `SW1–SW3`, indicator LEDs) on a single horizontal/vertical rail at one shared orientation, with their paired decoupling caps or series resistors mirrored in a parallel row directly beside them.
3. **Live Dimensions & Unit Switching**: Displaying board outline dimensions (`W × H mm` / `mil`) and cursor coordinates with a 1-click `mm ↔ mil` switch keeps mechanical clearances visible at all times.
4. **Side-by-Side Split Cross-Probing**: Viewing Schematic and 2D PCB simultaneously removes context switching when checking signal flow, decoupling assignments, or net topology.
5. **Silkscreen Discipline**: Even HeyPCB's automated board had minor silkscreen collisions (`C3`/`D3` overlapping pads); keeping reference silkscreen clear of pads and courtyards beats commercial AI baselines.

---

## 3. Concrete Upgrades Implemented in ARC IDE

### A. Rust Placement Engine (`src-tauri/src/pcb/`)
- **`placement_elegance.rs`**:
  - `seat_mounting_holes`: Auto-seats unlocked `MountingHole*` / `H*` / `MH*` footprints symmetrically at corners first, then long-edge midpoints.
  - `align_repeated_part_arrays`: Detects 4+ identical unlocked components (LEDs, switches, buttons, pots, relays) and aligns them in a uniform row/column at one shared rotation and strictly equal pitch.
  - `align_coupled_passive_pairs`: Aligns 2-pin passives coupled by a private 2-pin signal net (LED + current-limiting resistor, RC filter pairs, voltage dividers) side-by-side with minimal pin-to-pin trace length and zero twist.
  - `evaluate_board_elegance`: Computes a deterministic `0–100` `BoardEleganceReport` (`space`, `connectors`, `order`, `proximity`, `holes`, plus hard legality gate at 49 if collisions or OOB parts exist) and surfaces `elegance_score` + `elegance_findings` in `PlacementPlanSummary` and MCP responses.

### B. Circuit Tab Workspace (`src/components/ecad/`)
- **Altium/HeyPCB Split View (`Schematic | PCB`)**: 1-click split toggle in `EcadToolbar.tsx` rendering Schematic and 2D PCB side-by-side in `EcadWorkspace.tsx` with instant synchronized component & net cross-probing.
- **Interactive Grouped BOM Inspector (`BomInspector.tsx`)**: New `BOM` tab in the right inspector grouping parts by `Value + Footprint`, showing Top/Bottom side counts, clickable ref chips, group highlight cycling, search filter, and 1-click CSV copy/download.
- **2D PCB Magnetic Measure Ruler + Pad Net/Pin Overlay (`pcb2dMeasureOverlay.ts` + `Pcb2DViewer.tsx`)**: Interactive `M` measure tool with pad-center & component-center magnetic snapping, live `ΔX`, `ΔY`, and `D` callout in `mm`/`mil`, plus toggleable in-pad pin-number & net-name labels.
- **KiCad 9 Layer Presets (`LayerPanel.tsx`)**: 1-click `Default`, `Top`, `Bottom`, `Fab`, and `All` layer visibility presets.
- **Status Bar Board Dimensions & `mm/mil` Toggle (`EcadStatusBar.tsx`)**: Displays live `W × H` board dimensions, cursor coordinates on both Schematic and PCB 2D, and a clickable `mm / mil` unit switch.
