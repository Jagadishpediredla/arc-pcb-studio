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


// 8. ecadBatchHelpers.ts & ecadTools.ts: Accept both nested step.params and flat step fields (e.g. width_mm/height_mm)
patchFile(
  'src/services/ecad/ecadBatchHelpers.ts',
  (src) => {
    let out = src;
    out = out.replace(
      'const stepParams = { ...(step?.params || {}) };',
      'const { action: _stepAct, params: _nestedStepParams, ...flatStepParams } = (step || {}) as Record<string, any>;\n        const stepParams = { ...flatStepParams, ...(_nestedStepParams || {}) };'
    );
    return out;
  },
  'ecadBatchHelpers: merge flat step fields with nested params'
);

patchFile(
  'src/services/tools/executor/handlers/ecadTools.ts',
  (src) => {
    let out = src;
    out = out.replace(
      "            const rawParams = args?.params || {};\n            if (args?.action === 'sync_from_schematic' && !rawParams.bypass_gate) {",
      "            const { pcb_path: _pp, action: _act, params: _np, silent: _sl, steps: _st, stop_on_error: _soe, ...flatPcbArgs } = (args || {}) as Record<string, any>;\n            const rawParams = { ...flatPcbArgs, ...(args?.params || {}) };\n            if (args?.action === 'sync_from_schematic' && !rawParams.bypass_gate) {"
    );
    return out;
  },
  'ecadTools: merge flat ecad_edit_pcb args with nested params'
);

// 9. passGrouper.ts: Stable per-pass thought key + never re-expand finished pre-tool thoughts after tool completion
patchFile(
  'src/components/Chat/node/passGrouper.ts',
  (src) => {
    let out = src;
    out = out.replace(
      'key: nextKey(`thought-${pIdx}-${i}-${part.order ?? i}`),',
      'key: nextKey(`thought-pass-${pIdx}`),'
    );
    out = out.replace(
      "const hasRunningToolInPass = pass.tools.some((t) => t.status === 'running' || t.status === 'pending');",
      'const hasAnyToolInPass = pass.tools.length > 0;'
    );
    out = out.replace(
      'const isActiveThought = !hasVisibleText && !hasRunningToolInPass && thIdx === pass.thoughts.length - 1;',
      'const isActiveThought = !hasVisibleText && !hasAnyToolInPass && thIdx === pass.thoughts.length - 1;'
    );
    return out;
  },
  'passGrouper: stable thought keys & prevent post-tool re-expand blink'
);

// 10. ThinkingProcess.tsx: Remove fade-in blink on mount + fix inner streaming scroll lock/cleanup
patchFile(
  'src/components/Chat/ThinkingProcess.tsx',
  (src) => {
    let out = src;
    out = out.replace(
      'className="mb-1 w-full animate-in fade-in slide-in-from-top-1 duration-500 pl-0.5"',
      'className="mb-1 w-full pl-0.5 [overflow-anchor:none]"'
    );
    out = out.replace(
      `    // Throttled non-blocking auto-scroll to bottom while streaming
    const lastScrollTimeRef = useRef<number>(0);
    useEffect(() => {
        if (!isStreaming || !isExpanded || !scrollContainerRef.current) return;

        const now = performance.now();
        if (now - lastScrollTimeRef.current < 100) return; // Throttle to max 10fps to prevent layout thrashing
        lastScrollTimeRef.current = now;

        const frameId = requestAnimationFrame(() => {
            const el = scrollContainerRef.current;
            if (!el) return;
            // Only auto-scroll if user is already near bottom (within 80px)
            const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (isNearBottom) {
                el.scrollTop = el.scrollHeight;
            }
        });
        return () => cancelAnimationFrame(frameId);
    }, [text, isStreaming, isExpanded]);`,
      `    // Stable non-flickering inner auto-scroll while streaming reasoning
    const isInnerNearBottomRef = useRef<boolean>(true);
    const innerScrollRafRef = useRef<number | null>(null);
    useEffect(() => {
        return () => {
            if (innerScrollRafRef.current !== null) {
                cancelAnimationFrame(innerScrollRafRef.current);
                innerScrollRafRef.current = null;
            }
        };
    }, []);
    useEffect(() => {
        if (!isStreaming || !isExpanded || !isInnerNearBottomRef.current) return;
        if (innerScrollRafRef.current !== null) return;
        innerScrollRafRef.current = requestAnimationFrame(() => {
            innerScrollRafRef.current = null;
            const el = scrollContainerRef.current;
            if (!el || !isInnerNearBottomRef.current) return;
            el.scrollTop = el.scrollHeight;
        });
    }, [text, isStreaming, isExpanded]);`
    );
    out = out.replace(
      'className="custom-scrollbar max-h-[220px] overflow-y-auto font-display text-[11px] leading-relaxed text-slate-400/70 italic border-none pl-3 ml-0.5 bg-card/40 rounded-lg p-2"',
      `onScroll={(e) => {
                            const el = e.currentTarget;
                            isInnerNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
                        }}
                        className="custom-scrollbar max-h-[220px] overflow-y-auto overscroll-contain [overflow-anchor:none] font-display text-[11px] leading-relaxed text-slate-400/70 italic border-none pl-3 ml-0.5 bg-card/40 rounded-lg p-2"`
    );
    return out;
  },
  'ThinkingProcess: eliminate fade-in blink & stabilize inner auto-scroll'
);

// 11. ChatSidebar.tsx: Disable browser CSS scroll anchoring on chat scroll container
patchFile(
  'src/components/Chat/ChatSidebar.tsx',
  (src) =>
    src.replace(
      "style={{ scrollBehavior: 'auto', overflowAnchor: isAnyEmptyState ? 'none' : 'auto' }}",
      "style={{ scrollBehavior: 'auto', overflowAnchor: 'none' }}"
    ),
  'ChatSidebar: disable browser scroll-anchoring oscillation'
);

// 12. ChatMessageListViewport.tsx: Remove contentVisibility height-snap & disable sentinel scroll-anchoring
patchFile(
  'src/components/Chat/viewport/ChatMessageListViewport.tsx',
  (src) => {
    let out = src;
    out = out.replace(
      `                                style={
                                    !isEffectivelyLast && !msg.isStreaming
                                        ? { contentVisibility: 'auto', containIntrinsicSize: '0 96px' }
                                        : undefined
                                }`,
      '                                style={{ overflowAnchor: \x27none\x27 }}'
    );
    out = out.replace(
      "style={{ overflowAnchor: 'auto' }}",
      "style={{ overflowAnchor: 'none' }}"
    );
    return out;
  },
  'ChatMessageListViewport: remove contentVisibility height snaps'
);

// 13. useChatScrollManager.ts: Eliminate ResizeObserver chase oscillation & false userScrollingUp on height shrink
patchFile(
  'src/components/Chat/hooks/useChatScrollManager.ts',
  (src) => {
    let out = src;
    out = out.replace(
      '    const lastScrollTopRef = useRef<number>(0);',
      '    const lastScrollTopRef = useRef<number>(0);\n    const lastScrollHeightRef = useRef<number>(0);'
    );
    out = out.replace(
      '        if (!immediate && !isAtBottomRef.current) return;\n        container.scrollTop = container.scrollHeight;',
      '        if (!immediate && !isAtBottomRef.current) return;\n        programmaticScrollUntilRef.current = performance.now() + 120;\n        container.scrollTop = container.scrollHeight;'
    );
    out = out.replace(
      '        isAtBottomRef.current = true;\n        setIsAtBottom(true);\n        setIsScrolledUp(false);\n        container.scrollTop = container.scrollHeight;',
      '        isAtBottomRef.current = true;\n        setIsAtBottom(true);\n        setIsScrolledUp(false);\n        programmaticScrollUntilRef.current = performance.now() + 200;\n        container.scrollTop = container.scrollHeight;'
    );
    out = out.replace(
      `        const prevScrollTop = lastScrollTopRef.current;
        lastScrollTopRef.current = scrollTop;

        const isProgrammatic = performance.now() < programmaticScrollUntilRef.current;
        const userScrollingUp = !isProgrammatic && scrollTop < prevScrollTop - 2;`,
      `        const prevScrollTop = lastScrollTopRef.current;
        const prevScrollHeight = lastScrollHeightRef.current;
        lastScrollTopRef.current = scrollTop;
        lastScrollHeightRef.current = scrollHeight;

        const isProgrammatic = performance.now() < programmaticScrollUntilRef.current;
        const contentShrank = prevScrollHeight > 0 && scrollHeight < prevScrollHeight - 1;
        const userScrollingUp = !isProgrammatic && !contentShrank && scrollTop < prevScrollTop - 2;`
    );
    out = out.replace(
      `            programmaticScrollUntilRef.current = performance.now() + 90;
            // Instant snap on huge jumps (initial load / image pop); silky damped glide while streaming
            if (delta > 360 || delta < 1.5) {
                el.scrollTop = targetTop;
            } else {
                el.scrollTop += Math.max(1.5, delta * 0.32);
                pendingRaf = requestAnimationFrame(updateScroll);
            }`,
      `            programmaticScrollUntilRef.current = performance.now() + 120;
            el.scrollTop = targetTop;`
    );
    return out;
  },
  'useChatScrollManager: direct bottom pin & ignore scrollHeight shrink'
);

console.log('ARC Circuit studio patches complete.');
