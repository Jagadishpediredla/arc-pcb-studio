# ARC PCB Studio

Standalone, production-grade **Agentic ECAD, Schematic & PCB Design Studio** powered by:
- **Zero-Copy Live Architecture:** Directly sources the Schematic Engine, 2D/3D PCB Engine, FastRoute autorouter (`fr-*`), KiCad S-expression linter/validators, and **Pico Agent** orchestration + system prompts from `../arc-ide`.
- **Cloud-Run Native Inference:** Connects directly to **ARC Cloud Engine** (`https://arc-cloud-engine-374358870768.asia-south1.run.app`) with no local server required.
- **Standalone Git Repo:** Maintains its own independent Git history while picking up live `arc-ide` updates automatically on `npm run tauri dev` and `npm run tauri build`.

## Commands
```bash
npm install
npm run tauri dev
npm run tauri build
```
