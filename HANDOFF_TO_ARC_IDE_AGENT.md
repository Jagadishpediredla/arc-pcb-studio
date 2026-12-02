# Handoff & Verification Guide for `arc-ide` Agent

> **Copy-Paste Prompt for your `arc-ide` Agent:**
> Read `C:\work\arc-pcb-studio\HANDOFF_TO_ARC_IDE_AGENT.md`. Confirm the live-source wiring to `C:\work\arc-ide`, run `npm run tauri dev` inside `C:\work\arc-pcb-studio`, verify that Schematic, 2D PCB, 3D PCB, Circuit Lab, and Pico Agent (via Cloud Run `https://arc-cloud-engine-374358870768.asia-south1.run.app`) all run end-to-end without missing Tauri commands or runtime errors, and fix/report any gaps.

---

## 1. How `arc-pcb-studio` Is Built (Zero-Copy Live Sourcing)

`C:\work\arc-pcb-studio` does **not** duplicate `arc-ide`'s ECAD/PCB/Pico source code. It compiles and runs directly from `C:\work\arc-ide`:

- **Rust Backend (`src-tauri/src/lib.rs` & `src-tauri/Cargo.toml`):**
  - `#[path = "../../../arc-ide/src-tauri/src/ecad/mod.rs"] pub mod ecad;`
  - `#[path = "../../../arc-ide/src-tauri/src/pcb/mod.rs"] pub mod pcb;`
  - FastRoute crates (`fr-dsn`, `fr-engine`, `fr-io`, `fr-settings`) linked from `../../arc-ide/src-tauri/crates/fr-*`.
- **Frontend (`vite.config.ts` & `tsconfig.json`):**
  - `@arc-ide` alias → `../arc-ide/src`
  - `publicDir` → `../arc-ide/public`
  - `standaloneCloudOverridePlugin()` intercepts `serverConfig` imports and redirects them to `src/standaloneServerConfig.ts`, forcing all LLM/agent traffic to **`https://arc-cloud-engine-374358870768.asia-south1.run.app`** (never localhost).
- **Standalone Shell (`src/`):**
  - `src/App.tsx` — Hosts `EcadWorkspace` + `CircuitWorkspace` + `PicoChatPanel`.
  - `src/components/PicoChatPanel.tsx` — Instantiates `PicoAgent` + `CloudFallbackAdapter` with persistent `localStorage` chat sessions and `PicoLifecycleStatusBar`.
  - `src/services/picoToolExecutor.ts` — Routes `ecad_*` and `arc_pcb_*` tool calls to Tauri `invoke(...)`.

---

## 2. What the `arc-ide` Agent Must Verify & Complete

1. **Launch & Render Check:**
   - Run `npm run tauri dev` in `C:\work\arc-pcb-studio`.
   - Confirm the main window opens, `EcadWorkspace` loads a sample/KiCad project, and **Schematic**, **2D PCB**, **3D PCB (Three.js)**, and **Circuit Lab** all render cleanly with zero console errors.
2. **Tauri Command Parity Check:**
   - `src-tauri/src/lib.rs` currently registers all `ecad::*`, `pcb::*`, and `read_file*` / `write_file*` commands.
   - If any `EcadWorkspace`, `CircuitWorkspace`, or `PicoAgent` action invokes a command from `arc-ide/src-tauri/src/commands.rs` (e.g. `list_directory`, `path_exists`, `run_command`, etc.) that is not yet registered in `arc-pcb-studio/src-tauri/src/lib.rs`, add it cleanly in `arc-pcb-studio/src-tauri/src/lib.rs`.
3. **Pico Agent + Cloud Run End-to-End Test:**
   - Send a real prompt in `PicoChatPanel` (e.g. *"Inspect the active schematic and run ERC"*).
   - Confirm `CloudFallbackAdapter` hits `https://arc-cloud-engine-374358870768.asia-south1.run.app`, receives a response, executes `ecad_*` / `arc_pcb_*` tools via `StandalonePicoToolExecutor`, and refreshes the canvas.
4. **Desktop Bundle Verification (Optional):**
   - Run `npm run tauri build` if you want to verify the standalone `.exe` / NSIS installer.
