# ARC Circuit (`arc-pcb-studio`)

**ARC Circuit** is a 100% standalone, native **Agentic ECAD, Schematic & 3D PCB Design Studio** built in **Rust + Tauri + React + WebGL** — with **zero KiCad installation required** and **zero external dependency on sibling repositories (`arc-ide`)**.

Everything needed to design, validate, route, simulate, and export production PCBs ships inside a single native repository and compiled desktop executable (`arc-pcb-studio.exe`).

---

## Core Standalone Capabilities

- **Multi-Sheet Hierarchical Schematic Engine:** Native KiCad S-expression (`.kicad_sch`) editing, symbol rendering, bi-directional net/bus cross-probing, and real-time Electrical Rules Check (**ERC**).
- **2D + 3D Synchronized PCB Viewport:** Hardware-accelerated Three.js/WebGL 3D hardware inspection alongside a locked **3D Top View + 2D Copper (`F.Cu` / `B.Cu`)** split view and translucent Gold Copper X-Ray stackup mode.
- **Pure-Rust FastRoute Autorouter (`fr-*`):** Embedded in-process Specctra DSN/SES trace router and copper pour zone filler — zero Java or KiCad CLI dependencies.
- **Real-Time Signal Integrity & `kisi-pi` 3D Thermal Solver:** Interactive net isolation, differential/bus classification overlay, IR-drop, and live surface thermal distribution heatmaps.
- **One-Click Fabrication Export:** Native pure-Rust exporter generating **RS-274X Gerbers**, **Excellon Drill**, **BOM CSV**, **Pick-and-Place (POS CSV)**, and **3D STEP** files.
- **Included Reference Hardware Projects (`examples/`):**
  - `industrial_plc_hub`
  - `industrial_16ch_plc_megaboard`
  - `drone_flight_controller`
  - `dual_mcu_sensor_fusion_hub`
  - `esp_sensor_hub`
  - `smart_motor_drive_controller`

---

## Installation

### Option 1: Install Prebuilt Windows Binary / Installer

1. Locate the compiled standalone outputs under `src-tauri/target/release/`:
   - **Standalone Executable:** `src-tauri/target/release/arc-pcb-studio.exe`
   - **Headless ECAD MCP Server Binary:** `src-tauri/target/release/arc-kicad-mcp.exe`
   - **Windows Installer (NSIS / MSI):**
     - `src-tauri/target/release/bundle/nsis/ARC Circuit_0.1.0_x64-setup.exe`
     - `src-tauri/target/release/bundle/msi/ARC Circuit_0.1.0_x64_en-US.msi`
2. Double-click `ARC Circuit_0.1.0_x64-setup.exe` (or `.msi`) to install, **or** copy `arc-pcb-studio.exe` directly to any clean directory on Windows 10/11 (x64 with WebView2 Runtime).

---

### Option 2: Build from Source

#### Prerequisites
- **Node.js** `>= 20` and **npm**
- **Rust toolchain** (`rustup`, `cargo`, `rustc` stable)
- **Windows:** Visual Studio Build Tools (C++ workload) & WebView2 Runtime

#### Setup & Run

```bash
# 1. Clone this standalone repository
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

## How to Test the Compiled Binary

### 1. Standalone Isolation Check
Confirm the executable runs with zero external workspace dependencies by copying `arc-pcb-studio.exe` (and optionally `examples/`) to an isolated temporary folder and launching it:

```powershell
New-Item -ItemType Directory -Force "$env:TEMP\arc-circuit-test" | Out-Null
Copy-Item "src-tauri\target\release\arc-pcb-studio.exe" "$env:TEMP\arc-circuit-test\arc-pcb-studio.exe"
Copy-Item -Recurse -Force "examples" "$env:TEMP\arc-circuit-test\examples"
Set-Location "$env:TEMP\arc-circuit-test"
.\arc-pcb-studio.exe
```

### 2. End-to-End Application Verification Checklist
1. **Project Load & Schematic Capture:**
   - Open `examples\industrial_plc_hub` (auto-loaded or selectable from Home).
   - Switch to the **Schematic** tab: zoom in on regulators/MCUs (e.g., `U3 AMS1117-3.3`), click/hover net labels (`+5V`, `+3V3`, `I2C_SDA`) to confirm live cross-highlighting, toggle hierarchical sheets, and confirm **ERC** reports clean status.
2. **2D PCB, 3D Hardware & Split Lock:**
   - Switch to **3D**: orbit components, hover any SMD pad/body to inspect its live net tooltip, toggle **3D Top + 2D Copper Split View**, and verify synchronized panning/zooming.
   - Toggle **X-Ray** mode to verify translucent internal copper layers & stitched vias.
3. **Signal Integrity & 3D Thermal Physics:**
   - Open the right **Power & Signals** inspector: run **Signal** overlay (verify high-speed/bus net coloring) and **Thermal** simulation (verify live temperature scale and hotspot rendering).
4. **AI Circuit Generation & Manufacturing Export:**
   - Clear chat at top-left and prompt the agent to create or inspect a board; verify automatic schematic + PCB generation without console errors.
   - Click **Export -> Manufacturing Package** to verify `Gerbers`, `Drill`, `BOM CSV`, `POS CSV`, and `STEP` output generation.
5. **CLI Companion Binary Smoke Test:**
   ```powershell
   '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | .\src-tauri\target\release\arc-kicad-mcp.exe
   ```
