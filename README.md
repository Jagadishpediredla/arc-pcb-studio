# ARC Circuit (`arc-pcb-studio`)

**Make in India Electronics & PCB Designing — Agentic Circuits for Production Standards & Fast Rust Verification**

**ARC Circuit** is a 100% standalone, native **Agentic ECAD, Schematic & 3D PCB Design Studio** built in **Rust + Tauri + React + WebGL** — with **zero KiCad installation required** and **zero external runtime dependencies**.

Built to solve India's costly multi-sample hardware prototyping bottleneck and remove manual ECAD skill barriers, ARC Circuit unifies autonomous part research, multi-sheet schematic synthesis, an **8-stage autonomous placement and routing system**, **deterministic real-world PCB & DFM verification rules**, and real-time 3D board inspection inside a single native desktop executable (`42 MB` Rust core).

---

## Key Engineering Capabilities

- **Autonomous Schematic Synthesis & Deep ERC:** Native S-expression (`.kicad_sch`) editing, hierarchical multi-sheet support, bi-directional net/bus cross-probing, and deterministic Electrical Rules Check (**ERC**).
- **8-Stage Placement & Proprietary Rust Copper Router:** 8-stage autonomous component identification, net-gravity placement legalizer, multi-layer copper autorouting, incremental A* trace polish, and copper pour zone filling — written natively in Rust.
- **Deterministic Production PCB & DFM Verification Rules:** Enforces copper clearance, annular rings, thermal relief, silkscreen collision checks, schematic-to-PCB net parity, and fab-house DFM gates (e.g., JLCPCB 2-layer / 4-layer compliance).
- **Synchronized 2D + 3D Hardware Viewport:** Hardware-accelerated Three.js/WebGL 3D board assembly alongside a locked **3D Top View + 2D Copper (`F.Cu` / `B.Cu`)** split view, X-Ray internal layer inspection, and 82-signal path tracing.
- **Signal Integrity & 3D Thermal Physics:** Interactive net isolation, bus classification overlay, IR-drop analysis, and live 3D surface thermal distribution heatmaps.
- **One-Click Fabrication Export:** Pure-Rust exporter generating **RS-274X Gerbers**, **Excellon Drill**, **BOM CSV**, **Pick-and-Place (POS CSV)**, and **3D STEP** packages.
- **Included Reference Hardware Projects (`examples/`):**
  - `industrial_plc_hub` *(106 parts, 86 nets, 78.0 × 99.0 mm — 0 ERC / 0 DRC errors)*
  - `industrial_16ch_plc_megaboard` *(250 parts)*
  - `dual_mcu_sensor_fusion_hub` *(184 parts)*
  - `drone_flight_controller`
  - `esp_sensor_hub`
  - `smart_motor_drive_controller`

---

## Prebuilt Releases & Installation (Windows x64)

Download the prebuilt standalone executable or Windows installers directly from **[GitHub Releases](https://github.com/Jagadishpediredla/arc-pcb-studio/releases)**:

- **Windows Installer (NSIS):** `ARC.Circuit_0.1.0_x64-setup.exe`
- **Windows Installer (MSI):** `ARC.Circuit_0.1.0_x64_en-US.msi`
- **Standalone Portable Executable:** `arc-pcb-studio.exe`
- **Headless ECAD MCP Server:** `arc-kicad-mcp.exe`

---

## Build from Source

### Prerequisites
- **Node.js** `>= 20` and **npm**
- **Rust toolchain** (`rustup`, `cargo`, `rustc` stable)
- **Windows:** Visual Studio Build Tools (C++ workload) & WebView2 Runtime

### Setup & Run

```bash
# 1. Clone this repository
git clone https://github.com/Jagadishpediredla/arc-pcb-studio.git
cd arc-pcb-studio

# 2. Configure environment (connects directly to ARC Cloud Run Engine)
cp .env.example .env

# 3. Install frontend dependencies
npm install

# 4. Run desktop app in development mode
npm run tauri dev

# 5. Build production standalone binaries & installers
npm run tauri build -- --ignore-version-mismatches
```

---

## Evaluation & Verification Alignment

Full reproducible proof, benchmark outputs, and smoke-test commands are documented in **[VERIFICATION_REPORT.md](./VERIFICATION_REPORT.md)**:

| Dimension | Weight | Verified Evidence |
| :--- | :---: | :--- |
| **Working Implementation** | **25%** | Standalone Rust + Tauri v2 app + prebuilt Win x64 binaries/installers in [Release v0.1.0](https://github.com/Jagadishpediredla/arc-pcb-studio/releases/tag/v0.1.0) |
| **Accuracy & Validation** | **25%** | `Production` deterministic PCB/DFM rules; `industrial_plc_hub` passes with `0` ERC, `0` DRC, `59/59` part parity, `169/169` pin parity |
| **Meaningful Variation** | **20%** | `6` distinct multi-domain reference boards in `examples/` (PLC, Drone FC, Dual-MCU Fusion, Motor Drive, ESP Sensor) |
| **Originality & Engineering** | **15%** | `42 MB` Rust core (`0.38s` boot), **8-stage placement & proprietary Rust copper router**, 3D thermal physics, `PicoAgent` RSI loop |
| **Practical Impact & Clarity** | **15%** | **Make in India Electronics & PCB Designing** — removes manual ECAD skill barriers & multi-sample prototyping bottlenecks |

---

## Verification Checklist

1. **Schematic Capture & ERC:** Open `examples/industrial_plc_hub`, switch to **Schematic**, inspect nets (`+5V`, `+3V3`, `I2C_SDA`), and run **ERC** (`0` errors).
2. **2D Copper, 3D Assembly & Split View:** Switch to **3D**, inspect SMD pads and net tooltips, toggle **3D Top + 2D Copper Split View**, and verify **X-Ray** mode.
3. **Signal Path & Thermal Simulation:** Open **Power & Signals** to inspect bus/signal routing and live 3D thermal distribution.
4. **Manufacturing Export:** Click **Export → Manufacturing Package** to generate `Gerbers`, `Drill`, `BOM CSV`, `POS CSV`, and `STEP`.
