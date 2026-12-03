#!/usr/bin/env node
/**
 * apply-studio-patches.mjs — Deterministic post-sync patches for ARC Circuit standalone.
 *
 * Runs automatically at the end of `npm run sync:arc-ide` so every time you pull
 * the latest 3D rendering, placement engine, routing engine, and Rust crates from
 * `arc-ide`, ARC Circuit's standalone UI discipline and PCB-bounded 3D grid stay
 * intact with zero manual parallel editing.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VENDOR_ROOT = path.resolve(__dirname, '../vendor/arc-ide');

function patchFile(relPath, transform, label) {
  const fullPath = path.join(VENDOR_ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    console.warn(`  [SKIP] ${label} — missing ${relPath}`);
    return false;
  }
  const before = fs.readFileSync(fullPath, 'utf8');
  const after = transform(before);
  if (after === before) {
    console.log(`  [OK]   ${label} (already applied)`);
    return true;
  }
  fs.writeFileSync(fullPath, after, 'utf8');
  console.log(`  [PATCH] ${label}`);
  return true;
}

console.log('Applying ARC Circuit standalone patches to vendor/arc-ide...');

// 1. Pcb3DViewer.tsx: Disable giant overhanging world-space GridHelper so ONLY the
//    in-PCB CAD grid overlay renders strictly inside the PCB board boundary.
patchFile(
  'src/components/ecad/Pcb3DViewer.tsx',
  (src) => {
    let out = src;
    // Hide the giant world floor grid everywhere its visibility is toggled
    out = out.replace(
      /gridRef\.current\.visible\s*=\s*\(placementCtrlRef\.current\?\.showGrid\s*\?\?\s*true\)[^;]*;/g,
      'gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */'
    );
    out = out.replace(
      /gridRef\.current\.visible\s*=\s*placementCtrl\.showGrid[^;]*;/g,
      'gridRef.current.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */'
    );
    // Also hide immediately upon creation
    out = out.replace(
      /grid\.raycast\s*=\s*\(\)\s*=>\s*\{\};(\s*\r?\n\s*)scene\.add\(grid\);/,
      'grid.raycast = () => {};\n            grid.visible = false; /* ARC Circuit: strictly PCB-bounded grid only */$1scene.add(grid);'
    );
    return out;
  },
  'Pcb3DViewer: disable overflowing outer floor grid'
);

// 2. pcb3dBoardGrid.ts: Strictly clip the in-PCB CAD grid overlay inside the PCB
//    substrate boundary (inset by 0.25% + UV edge mask) so zero lines ever bleed outside.
patchFile(
  'src/components/ecad/pcb3dBoardGrid.ts',
  (src) => {
    let out = src;
    if (!out.includes('varying vec2 vBoardUv;')) {
      out = out.replace(
        'varying vec3 vWorldPos;\nvoid main() {',
        'varying vec3 vWorldPos;\nvarying vec2 vBoardUv;\nvoid main() {\n    vBoardUv = uv;'
      );
      out = out.replace(
        'varying vec3 vWorldPos;\n\nfloat gridLineAlpha(',
        'varying vec3 vWorldPos;\nvarying vec2 vBoardUv;\n\nfloat gridLineAlpha('
      );
      out = out.replace(
        'void main() {\n    vec2 safeScale',
        'void main() {\n    if (vBoardUv.x < 0.002 || vBoardUv.x > 0.998 || vBoardUv.y < 0.002 || vBoardUv.y > 0.998) discard;\n    vec2 safeScale'
      );
    }
    out = out.replace(
      'const geo = new THREE.PlaneGeometry(width, depth);',
      'const geo = new THREE.PlaneGeometry(Math.max(width * 0.996, 1e-4), Math.max(depth * 0.996, 1e-4));'
    );
    return out;
  },
  'pcb3dBoardGrid: strict PCB boundary UV clip & inset'
);

// 3. ChatInputBox.tsx: Minimal accurate placeholder (no "/ for actions" since / is disabled)
patchFile(
  'src/components/Chat/input/ChatInputBox.tsx',
  (src) => src.replace(/'Command Pico, \/ for actions\.\.\.'/g, "'Ask Pico...'"),
  'ChatInputBox: clean minimal placeholder ("Ask Pico...")'
);

// 4. ChatHeaderToolbar.tsx: Omit Agent Settings gear button in standalone ARC Circuit
patchFile(
  'src/components/Chat/header/ChatHeaderToolbar.tsx',
  (src) =>
    src.replace(
      /<button\s+onClick=\{onToggleSettings\}[\s\S]*?data-tooltip-below="Agent Settings"[\s\S]*?<\/button>/g,
      '{/* ARC Circuit: Settings removed */}'
    ),
  'ChatHeaderToolbar: remove Settings gear button'
);

// 5. EcadToolbar.tsx: Hide external KiCad status badge & KiCad dropdown in standalone mode
patchFile(
  'src/components/ecad/EcadToolbar.tsx',
  (src) => {
    let out = src;
    out = out.replace(
      'const showKicadTag = Boolean(dependencyReport) && !kicadTagDismissed;',
      'const showKicadTag = false; /* ARC Circuit: standalone pure-Rust engine */'
    );
    out = out.replace(
      '<div ref={kicadMenuRef} className="relative flex items-center">',
      '<div ref={kicadMenuRef} className="hidden relative items-center">'
    );
    return out;
  },
  'EcadToolbar: hide external KiCad dropdown & badge'
);


// 6. Isolate ARC Circuit Pico chat session ID from arc-ide (~/.arc/sessions/spec_pico_arc_circuit_primary)
for (const rel of [
  "src/services/agents/canonicalAgentNames.ts",
  "src/components/Chat/pipeline/picoContextDelta.ts",
  "src/store/chatCache/chatBootPersistence.ts",
  "src/utils/harness/harnessChatBridge.ts",
]) {
  patchFile(
    rel,
    (src) => src.replace(/spec_pico_primary/g, "spec_pico_arc_circuit_primary").replace(/global::__pico__/g, "global::__arc_circuit_pico__"),
    `${rel}: isolate ARC Circuit Pico session ID`
  );
}


// 7. cdpTransport.ts: Support ARC Circuit standalone dev port (1425) and isolated CDP port (9425)
patchFile(
  'src/services/web/cdpTransport.ts',
  (src) =>
    src
      .replace(
        "return origin === 'http://localhost:1420' || origin === 'http://127.0.0.1:1420';",
        "return origin === 'http://localhost:1425' || origin === 'http://127.0.0.1:1425' || origin === 'http://localhost:1420' || origin === 'http://127.0.0.1:1420';"
      )
      .replace(
        'fetch(`http://${host}:9422/json`',
        'fetch(`http://${host}:9425/json`'
      ),
  'cdpTransport: isolate ARC Circuit CDP port 9425 & dev port 1425'
);

console.log('ARC Circuit studio patches complete.');
