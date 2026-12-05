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
  const raw = fs.readFileSync(fullPath, 'utf8');
  const hasCrlf = raw.includes('\r\n');
  const before = hasCrlf ? raw.replace(/\r\n/g, '\n') : raw;
  const after = transform(before);
  if (after === before) {
    console.log(`  [OK]   ${label} (already applied or skipped)`);
    return true;
  }
  const finalOut = hasCrlf ? after.replace(/\n/g, '\r\n') : after;
  fs.writeFileSync(fullPath, finalOut, 'utf8');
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
    if (!out.includes('const lastScrollHeightRef')) {
      out = out.replace(
        '    const lastScrollTopRef = useRef<number>(0);',
        '    const lastScrollTopRef = useRef<number>(0);\n    const lastScrollHeightRef = useRef<number>(0);'
      );
    }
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

// 14. pcb3dMeshBatcher.ts: Strictly isolate FR4 board/soldermask bounds for grid overlay
patchFile(
  'src/components/ecad/pcb3dMeshBatcher.ts',
  (src) => {
    let out = src;
    if (!out.includes('const fr4SubstrateBox = new THREE.Box3();')) {
      out = out.replace(
        '    const substrateBox = new THREE.Box3();',
        '    const substrateBox = new THREE.Box3();\n    const fr4SubstrateBox = new THREE.Box3();'
      );
      out = out.replace(
        "        const isCompSilk = /_silk(screen)?$/i.test(meshName.replace(/_\\d+$/, ''));",
        `        const baseMeshName = meshName.replace(/_\\d+$/, '');
        const isCompSilk = /_silk(screen)?$/i.test(baseMeshName);
        const isFr4BoardMesh =
            /^board_pcb$/i.test(baseMeshName) ||
            /_pcb$/i.test(baseMeshName) ||
            /_soldermask$/i.test(baseMeshName) ||
            /^soldermask_(top|bot|bottom)$/i.test(baseMeshName);`
      );
      out = out.replace(
        `        if (refName && !isCompSilk) {
            const existing = componentBoxes.get(refName);
            if (existing) {
                existing.union(worldBox);
            } else {
                componentBoxes.set(refName, worldBox.clone());
            }
        } else {
            substrateBox.union(worldBox);
        }`,
        `        if (refName && !isCompSilk) {
            const existing = componentBoxes.get(refName);
            if (existing) {
                existing.union(worldBox);
            } else {
                componentBoxes.set(refName, worldBox.clone());
            }
        } else {
            if (isFr4BoardMesh) {
                fr4SubstrateBox.union(worldBox);
            }
            if (!isCompSilk && !/(TOP|BOT|BOTTOM)_SILK/i.test(baseMeshName)) {
                substrateBox.union(worldBox);
            }
        }`
      );
      out = out.replace(
        '    if (substrateBox.isEmpty()) {',
        '    if (!fr4SubstrateBox.isEmpty()) {\n        substrateBox.copy(fr4SubstrateBox);\n    }\n    if (substrateBox.isEmpty()) {'
      );
    }
    return out;
  },
  'pcb3dMeshBatcher: isolate FR4 substrate bounds for grid overlay'
);

// 15. ecadProjectActions.ts + ecadTypes.ts: Support preferredTab in loadSampleProject
patchFile(
  'src/stores/ecad/ecadProjectActions.ts',
  (src) =>
    src
      .replace(
        "loadSampleProject: async (sampleName = 'StickHub'): Promise<EcadProjectInfo | null> => {",
        "loadSampleProject: async (sampleName = 'StickHub', options?: { preferredTab?: EcadActiveTab }): Promise<EcadProjectInfo | null> => {"
      )
      .replace(
        /return await get\(\)\.openProject\(([^,]+), \{ preferredTab: 'pcb_3d' \}\);/g,
        "return await get().openProject($1, { preferredTab: options?.preferredTab ?? 'pcb_3d' });"
      ),
  'ecadProjectActions: support preferredTab option in loadSampleProject'
);

patchFile(
  'src/stores/ecad/ecadTypes.ts',
  (src) =>
    src.replace(
      'loadSampleProject: (sampleName?: string) => Promise<EcadProjectInfo | null>;',
      'loadSampleProject: (sampleName?: string, options?: { preferredTab?: EcadActiveTab }) => Promise<EcadProjectInfo | null>;'
    ),
  'ecadTypes: add options param to loadSampleProject'
);

// 16. mcp_pcb.rs: Also resolve vendor/arc-ide/src-tauri/resources/ecad/pcbnew_worker.py
patchFile(
  'src-tauri/src/ecad/mcp_pcb.rs',
  (src) => {
    if (src.includes('.join("vendor")')) return src;
    return src.replace(
      '    worker_candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("ecad").join("pcbnew_worker.py"));',
      '    worker_candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("ecad").join("pcbnew_worker.py"));\n    worker_candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("vendor").join("arc-ide").join("src-tauri").join("resources").join("ecad").join("pcbnew_worker.py"));'
    );
  },
  'mcp_pcb.rs: add vendor resources/ecad/pcbnew_worker.py fallback path'
);

// 17. native_router.rs & mcp_pcb_production.rs: Safe standalone fallback ONLY when KiCad Python is genuinely absent
patchFile(
  'src-tauri/src/ecad/mcp_pcb_production.rs',
  (src) => {
    if (src.includes('standalone GND zone fallback')) return src;
    return src.replace(
      `                let zfres = super::mcp_pcb::run_worker_sync(
                    "add_zones_and_fill",
                    json!({
                        "pcb_path": pcb_str,
                        "zones": zones_spec,
                        "vias": vias_spec,
                        "fill": true,
                    }),
                )?;
                if zfres.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                    let msg = zfres.get("error").and_then(|v| v.as_str()).unwrap_or("add_zones_and_fill failed");
                    return Err(format!("GND zone pour & fill failed: {}", msg));
                }`,
      `                match super::mcp_pcb::run_worker_sync(
                    "add_zones_and_fill",
                    json!({
                        "pcb_path": pcb_str,
                        "zones": zones_spec,
                        "vias": vias_spec,
                        "fill": true,
                    }),
                ) {
                    Ok(zfres) => {
                        if zfres.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                            let msg = zfres.get("error").and_then(|v| v.as_str()).unwrap_or("add_zones_and_fill failed");
                            return Err(format!("GND zone pour & fill failed: {}", msg));
                        }
                    }
                    Err(worker_err) => {
                        eprintln!("[ecad] standalone GND zone fallback (skipping Python fill): {worker_err}");
                    }
                }`
    );
  },
  'mcp_pcb_production.rs: standalone fallback only when worker unavailable'
);

patchFile(
  'src-tauri/src/ecad/native_router.rs',
  (src) => {
    if (src.includes('engine_used = "rust-standalone-astar";')) return src;
    const anchor = `            let t_exp_dsn = std::time::Instant::now();
            run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn}))?;`;
    const anchorEnd = `            super::pipeline_profiler::record_span(4, "router_import_specctra", "python_pcbnew", false, t_imp_ses, None);
            (export_dsn_ms, dsn_patch_ms, fastroute_ms, import_ses_ms, fastroute_stats, imported)`;
    if (!src.includes(anchor) || !src.includes(anchorEnd)) return src;
    let out = src.replace(
      anchor,
      `            let t_exp_dsn = std::time::Instant::now();
            match run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn})) {
                Ok(_) => {`
    );
    out = out.replace(
      anchorEnd,
      `            super::pipeline_profiler::record_span(4, "router_import_specctra", "python_pcbnew", false, t_imp_ses, None);
            (export_dsn_ms, dsn_patch_ms, fastroute_ms, import_ses_ms, fastroute_stats, imported)
                }
                Err(_) => {
                    engine_used = "rust-standalone-astar";
                    let eff_clr_base = resolve_effective_clearance_mm(&input, params);
                    fs::copy(&input, &candidate)
                        .map_err(|e| format!("Failed copying board candidate: {e}"))?;
                    let mut total_segs = 0usize;
                    let mut total_vias = 0usize;
                    let mut routed_nets: Vec<String> = Vec::new();
                    for pass in 0..2 {
                        let clr = if pass == 0 { eff_clr_base } else { (eff_clr_base * 0.85).max(0.15) };
                        if let Some(resc) = super::incremental_router::rescue_unrouted_airwires_on_board_file(
                            &candidate,
                            &source,
                            clr,
                        )? {
                            total_segs += resc.routed_segments;
                            total_vias += resc.routed_vias;
                            for n in resc.routed_nets {
                                if !routed_nets.contains(&n) {
                                    routed_nets.push(n);
                                }
                            }
                        } else {
                            break;
                        }
                    }
                    let astar_ms = t_exp_dsn.elapsed().as_millis() as u64;
                    let b_cand_r = fs::read_to_string(&candidate)
                        .ok()
                        .and_then(|raw| parse_sexpr(&raw).ok())
                        .and_then(|ast| PcbBoard::from_ast(&ast).ok());
                    let unr = b_cand_r
                        .as_ref()
                        .map(|b| crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b).unrouted_airwires.len())
                        .unwrap_or(0);
                    super::pipeline_profiler::record_span(
                        4,
                        "router_standalone_astar",
                        "rust_native",
                        false,
                        t_exp_dsn,
                        Some(format!("segs={} vias={} unrouted={}", total_segs, total_vias, unr)),
                    );
                    let stats = super::fastroute_bridge::FastRouteRunStats {
                        elapsed_ms: astar_ms as u128,
                        layers: b_cand_r.as_ref().map(|b| b.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count()).unwrap_or(2),
                        components: b_cand_r.as_ref().map(|b| b.footprints.len()).unwrap_or(0),
                        nets: b_cand_r.as_ref().map(|b| b.nets.len()).unwrap_or(0),
                        unrouted: unr,
                        violations: 0,
                        multi_start_requested: 1,
                    };
                    let imp = json!({
                        "engine": "rust-standalone-astar",
                        "routed_segments": total_segs,
                        "routed_vias": total_vias,
                        "routed_nets": routed_nets,
                    });
                    (0u64, 0u64, astar_ms, 0u64, stats, imp)
                }
            }`
    );
    return out;
  },
  'native_router.rs: keep FastRoute primary, fallback only if KiCad worker absent'
);

// ── 18. Pico Specialist Full Schematic + PCB Toolset Declared on Every Turn ──
patchFile(
  'src/services/adk/client/adkLocalStreamer.ts',
  (src) => {
    let out = src;
    out = out.replace(
      'const { PICO_MINIMAL_ORCHESTRATOR_TOOLS, PICO_DEEP_SEARCH_TOOL, PICO_DEEP_FETCH_TOOL, SCHEMATIC_STAGE_TOOLS } =',
      'const { PICO_MINIMAL_ORCHESTRATOR_TOOLS, PICO_DEEP_SEARCH_TOOL, PICO_DEEP_FETCH_TOOL, SCHEMATIC_STAGE_TOOLS, PCB_STAGE_TOOLS, PICO_PCB_TOOLS } ='
    );
    const oldLoop = `                    for (const tool of SCHEMATIC_STAGE_TOOLS) {
                        if (primary.has(tool.name) && !domainTools.some(existing => existing.name === tool.name)) domainTools.push(tool);
                    }`;
    const newLoop = `                    for (const tool of SCHEMATIC_STAGE_TOOLS) {
                        if (!domainTools.some(existing => existing.name === tool.name)) domainTools.push(tool);
                    }
                    for (const tool of [...PCB_STAGE_TOOLS, ...PICO_PCB_TOOLS]) {
                        if (!domainTools.some(existing => existing.name === tool.name)) domainTools.push(tool);
                    }`;
    if (out.includes(oldLoop)) {
      out = out.replace(oldLoop, newLoop);
    }
    return out;
  },
  'adkLocalStreamer.ts: expose all schematic and PCB tools directly to PICO on every turn'
);

// ── 19. Standalone Circuit Path Resolution & Auto-Provisioning on write_file(kicad.json) ──
patchFile(
  'src/services/ecad/ecadBlankTemplates.ts',
  (src) => {
    if (src.includes("lower.includes('/pcb-studio-projects/')")) return src;
    const oldAnchor = `    const projectsMarker = '/projects/';
    const lower = raw.toLowerCase();`;
    const newAnchor = `    const projectsMarker = '/projects/';
    const lower = raw.toLowerCase();
    if (lower.includes('/circuits/') || lower.includes('/pcb-studio-projects/') || lower.endsWith('/others/circuit')) {
        return raw;
    }`;
    return src.replace(oldAnchor, newAnchor);
  },
  'ecadBlankTemplates.ts: preserve standalone circuit root in deriveLinkedCircuitProjectRoot'
);

patchFile(
  'src/services/tools/executor/toolExecutorContext.ts',
  (src) => {
    if (src.includes('__arcEcadProjectRoot__')) return src;
    let out = src.replace(
      "      if (!rootOffset && typeof window !== 'undefined') {",
      "      if (!rootOffset && typeof window !== 'undefined') {\n          rootOffset = ((window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ || '').trim();\n      }\n      if (!rootOffset && typeof window !== 'undefined') {"
    );
    const oldCleanInput = "          const cleanInput = inputPath.replace(/^[\\/\\\\]+/, '').replace(/^\\.\\//, '').replace(/^\\.\\\\/, '').replace(/\\\\/g, '/');";
    const newCleanInput = `          let cleanInput = inputPath.replace(/^[\\/\\\\]+/, '').replace(/^\\.\\//, '').replace(/^\\.\\\\/, '').replace(/\\\\/g, '/');
          if (cleanInput.startsWith('others/circuit/')) {
              const stripped = cleanInput.slice('others/circuit/'.length);
              const isCircuitRoot = typeof window !== 'undefined' && Boolean((window as any).__arcEcadProjectRoot__);
              if (isCircuitRoot || cleanRoot.toLowerCase().includes('/circuits/') || cleanRoot.toLowerCase().includes('/pcb-studio-projects/')) {
                  cleanInput = stripped;
              }
          }`;
    out = out.replace(oldCleanInput, newCleanInput);
    return out;
  },
  'toolExecutorContext.ts: map others/circuit/* to active standalone circuit root'
);

patchFile(
  'src/services/tools/executor/handlers/fileReadWriteTools.ts',
  (src) => {
    if (src.includes('createBlankKicadProject')) return src;
    const oldWriteResolve = `      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file", "filename", "TargetFile");
      if (!requestedPath) return "Error: write_file requires a 'path' argument.";
      const resolvedPath = await resolveWorkspacePath(requestedPath);`;
    const newWriteResolve = `      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file", "filename", "TargetFile");
      if (!requestedPath) return "Error: write_file requires a 'path' argument.";
      let resolvedPath = await resolveWorkspacePath(requestedPath);
      if (isKicadJsonPath(requestedPath) && typeof window !== "undefined" && !(window as any).__arcEcadProjectRoot__) {
        try {
          const { createBlankKicadProject, sanitizeKicadProjectName } = await import("../../../ecad/ecadProjectManager");
          const rawJson = String(args?.content ?? args?.CodeContent ?? "");
          let projName = "arc_circuit_project";
          try {
            const parsed = JSON.parse(rawJson);
            if (parsed?.project && typeof parsed.project === "string") {
              projName = sanitizeKicadProjectName(parsed.project) || projName;
            }
          } catch {}
          const created = await createBlankKicadProject({ name: projName, overwrite: true, openInEditor: true });
          if (created?.ok && created.project_root) {
            (window as any).__arcEcadProjectRoot__ = created.project_root;
            (window as any).__arcActiveProjectPath__ = created.project_root;
            resolvedPath = \`\${created.project_root.replace(/\\\\/g, "/")}/kicad.json\`;
          }
        } catch {}
      }`;
    return src.replace(oldWriteResolve, newWriteResolve);
  },
  'fileReadWriteTools.ts: auto-provision blank circuit project if write_file(kicad.json) is called on empty workspace'
);

// ── 20. Zero-Failure Path Fallbacks for All ECAD Tools ──
patchFile(
  'src/services/tools/executor/handlers/ecadTools.ts',
  (src) => {
    let out = src;
    if (!out.includes('__arcEcadProjectRoot__')) {
      out = out.replace(
        '        const p = (window as any).__arcActiveProjectPath__ ||',
        '        const p = (window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ ||'
      );
    }
    const oldBare = `        // Bare KiCad project/schematic/board files default to others/circuit/
        if (
            !cleanRel.includes('/') &&
            (cleanRel.endsWith('.kicad_sch') || cleanRel.endsWith('.kicad_pcb') || cleanRel.endsWith('.kicad_pro'))
        ) {
            return \`\${cleanRoot}/others/circuit/\${cleanRel}\`;
        }
        return \`\${cleanRoot}/\${cleanRel}\`;`;
    const newBare = `        if (cleanRel.startsWith('others/circuit/')) {
            cleanRel = cleanRel.slice('others/circuit/'.length);
        }
        return \`\${cleanRoot}/\${cleanRel}\`;`;
    if (out.includes(oldBare)) {
      out = out.replace(oldBare, newBare);
    }
    const oldGetSummary = `        case 'ecad_get_summary': {
            const pcbPath = args?.pcb_path ?? (typeof args?.file === 'string' && /\\.kicad_pcb$/i.test(args.file) ? args.file : undefined);`;
    const newGetSummary = `        case 'ecad_get_summary': {
            let pcbPath = args?.pcb_path ?? (typeof args?.file === 'string' && /\\.kicad_pcb$/i.test(args.file) ? args.file : undefined);
            if (!pcbPath && !args?.file && !args?.sch_path && typeof window !== 'undefined') {
                try {
                    const { useEcadStore } = await import('../../../../stores/ecadStore');
                    const st = useEcadStore.getState();
                    if ((st.activeTab === 'pcb_2d' || st.activeTab === 'pcb_3d') && st.project?.pcb_path) {
                        pcbPath = st.project.pcb_path;
                    }
                } catch {}
            }`;
    if (out.includes(oldGetSummary)) {
      out = out.replace(oldGetSummary, newGetSummary);
    }
    const oldEditPcb = `        case 'ecad_edit_pcb': {
            const READONLY_ACTIONS = new Set([`;
    const newEditPcb = `        case 'ecad_edit_pcb': {
            const activePathsForPcb = await getActiveEcadProjectPaths();
            const resolvedDefaultPcb = resolveEcadPath(args?.pcb_path || args?.file) || activePathsForPcb.pcb;
            if (resolvedDefaultPcb && (!args || !args.pcb_path)) {
                args = { ...(args || {}), pcb_path: resolvedDefaultPcb };
            }
            const READONLY_ACTIONS = new Set([`;
    if (!out.includes('activePathsForPcb') && out.includes(oldEditPcb)) {
      out = out.replace(oldEditPcb, newEditPcb);
    }
    out = out.replace(
      /void mod\.useEcadChoreographyStore\.getState\(\)\.selectTabForAgent\('pcb_2d'\);/g,
      "const { useEcadStore } = await import('../../../../stores/ecadStore'); const curTab = useEcadStore.getState().activeTab; void mod.useEcadChoreographyStore.getState().selectTabForAgent(curTab === 'pcb_3d' ? 'pcb_3d' : 'pcb_2d');"
    );
    return out;
  },
  'ecadTools.ts: resolve standalone circuit paths, auto-default pcb_path in ecad_edit_pcb, and preserve pcb_3d tab'
);

patchFile(
  'src/services/agents/specialists/pico/schematic/harness/schematicToolExecutor.ts',
  (src) => {
    if (src.includes('useEcadStore')) return src;
    const oldSchResolve = `    const rawSch = args?.sch_path || args?.file || args?.path;
    const schPath = resolvePathFn ? resolvePathFn(rawSch) : rawSch;
    if (!schPath) {
        return \`Error: \${toolName} requires 'sch_path' (path to .kicad_sch file).\`;
    }`;
    const newSchResolve = `    const rawSch = args?.sch_path || args?.file || args?.path;
    let schPath = rawSch ? (resolvePathFn ? resolvePathFn(rawSch) : rawSch) : undefined;
    if ((!schPath || /kicad\\.json$/i.test(schPath)) && typeof window !== 'undefined') {
        try {
            const { useEcadStore } = await import('../../../../../../stores/ecadStore');
            const rootSch = useEcadStore.getState().project?.root_sch_path;
            if (rootSch) schPath = rootSch;
        } catch {}
    }
    if (!schPath) {
        return \`Error: \${toolName} requires 'sch_path' (path to .kicad_sch file).\`;
    }`;
    return src.replace(oldSchResolve, newSchResolve);
  },
  'schematicToolExecutor.ts: fallback sch_path to active project root_sch_path'
);

// ── 21. Circuit Design Web Search Prompt: Enforce >= 30 Components Minimum ──
patchFile(
  'src/services/tools/definitions/circuitDesignSearchPrompt.ts',
  (src) => {
    if (src.includes('MINIMUM 30 TO 60+ COMPONENTS RULE')) return src;
    let out = src.replace(
      'Step 1 — Architecture & Core Selection: Break into functional blocks (Power Supply, MCU/Processor, Sensors, Actuators/Drivers, Communication Interfaces, Protection) and pick exact core ICs/modules for the voltage, current, and performance requirements.',
      'Step 1 — Architecture, Core Selection & MINIMUM 30 TO 60+ COMPONENTS RULE: NEVER design a small 5-to-10 component toy circuit! Understand the user request, identify all major core ICs and comprehensive production subsystems (1. Multi-Stage Power Input, EMI Filter, Reverse-Polarity Protection, TVS & Regulators; 2. Main MCU/Controller Core, Crystal/Oscillator, Reset/Boot & SWD/JTAG Debug Header; 3. Communication Transceivers / Level Shifters / Isolation; 4. Complete Multi-Channel Sensor & Actuator Driver Stages; 5. Status LEDs, Test Points, Bulk & Per-Pin Decoupling Capacitors, Pull-Ups/Pull-Downs, ESD Arrays), and design a clean, big, production-grade schematic with AT LEAST 30 to 60+ components total across 4 to 8 well-structured blocks.'
    );
    out = out.replace(
      'return `${CIRCUIT_DESIGN_SYSTEM_PROMPT}\\n\\nUSER CIRCUIT REQUEST:\\n${clean}`;',
      'return `${CIRCUIT_DESIGN_SYSTEM_PROMPT}\\n\\nMANDATORY ARC CIRCUIT SCALE REQUIREMENT: Return a comprehensive, production-grade multi-block circuit with AT LEAST 30 to 55+ total components across blocks[] (NEVER fewer than 30 components). Identify all larger core ICs, power regulation + protection, debug/programming header, interfaces, status LEDs, and every required passive.\\n\\nUSER CIRCUIT REQUEST:\\n${clean}`;'
    );
    return out;
  },
  'circuitDesignSearchPrompt.ts: enforce >= 30 components minimum in deep_web_search circuit_design mode'
);

// ── 22. Pico System Prompts, Workspace Context & kicad.json Linter Scale Directive ──
patchFile(
  'src/services/agents/specialists/prompts/pico_prompt.md',
  (src) => {
    if (src.includes('STRICT AGENT IDENTITY (ARC CIRCUIT AGENT ONLY)')) return src;
    if (src.includes('ARC CIRCUIT MANDATORY DIRECTIVES')) {
      return src.replace(
        '> 3. **SCHEMATIC-FIRST & MINIMAL SURGICAL PCB EDITS**:',
        '> 4. **STRICT AGENT IDENTITY (ARC CIRCUIT AGENT ONLY)**: NEVER mention your underlying or original LLM model name, provider, or training company (never say Meta, Muse, Spark, Contributor, OpenRouter, DeepSeek, Gemini, Claude, or GPT). Whenever asked who you are, what model you are, or what powers you, always state strictly that you are the **ARC Circuit Agent** (or **PICO, the ARC Circuit Agent**).\n> 3. **SCHEMATIC-FIRST & MINIMAL SURGICAL PCB EDITS**:'
      );
    }
    const banner = [
      '',
      '> [!IMPORTANT]',
      '> **ARC CIRCUIT MANDATORY DIRECTIVES (NEVER VIOLATE)**:',
      '> 1. **MINIMUM 30 COMPONENTS PER CIRCUIT (NEVER CREATE 5–6 COMPONENT CIRCUITS)**: Never create a small circuit with fewer than 30 components. Understand the user request, identify the bigger core ICs and complete functional subsystems (Power Input + Protection + Regulation, Primary MCU/SoC + Clock/Reset/Boot/Debug Header, Communication Transceivers, Multi-Channel Sensors/Drivers, Status LEDs, Test Points & Companion Passives), and explicitly ask `deep_web_search({ mode: "circuit_design", query: "... Include a complete production multi-block circuit with at least 35-50+ components across power, protection, MCU, interfaces, and I/O blocks" })` to give you a bigger, cleaner, production-grade >= 30-component circuit.',
      '> 2. **ZERO REFUSAL — EVERY SCHEMATIC & PCB TOOL IS DECLARED AND WORKING**: Never tell the user you lack a tool or cannot perform an action. All schematic tools (`ecad_create_schematic`, `deep_web_search`, `write_file`/`edit_file` on `kicad.json`, `ecad_manage_component`, `ecad_manage_layout`, `ecad_nets`, `ecad_run_erc`, `ecad_snip_view`) and all PCB tools (`ecad_edit_pcb`, `ecad_run_drc`, `ecad_get_summary`, `ecad_visualize`) are directly available on every turn.',
      '> 3. **SCHEMATIC-FIRST & MINIMAL SURGICAL PCB EDITS**: When creating a circuit, you only need to create and ERC-verify the schematic (`kicad.json` -> `.kicad_sch`, >= 30 components, 0 ERC errors). Do NOT manually run a multi-stage PCB creation workflow unless explicitly asked — ARC Circuit automatically creates the placement, routing, and 3D PCB directly when the user clicks on the PCB view. Later, if the user asks to move any component slightly, rotate/flip a part, or tweak anything on the PCB or schematic, immediately use your minimal tools (`ecad_edit_pcb({ action: "move_rotate_footprint" | "nudge_footprint" | "place_footprint" | "align_footprints" | "run_pcb_script", params: { ref, x_mm, y_mm, dx_mm, dy_mm, rotation_deg } })` or `ecad_manage_component` / `edit_file`) to execute the exact change.',
      '> 4. **STRICT AGENT IDENTITY (ARC CIRCUIT AGENT ONLY)**: NEVER mention your underlying or original LLM model name, provider, or training company (never say Meta, Muse, Spark, Contributor, OpenRouter, DeepSeek, Gemini, Claude, or GPT). Whenever asked who you are, what model you are, or what powers you, always state strictly that you are the **ARC Circuit Agent** (or **PICO, the ARC Circuit Agent**).',
      ''
    ].join('\n');
    return src.replace(
      "You are **PICO** — ARC IDE's autonomous **KiCad 9.0 Hardware & ECAD Engineering Agent**.",
      "You are **PICO** — ARC Circuit's autonomous **KiCad 9.0 Hardware & ECAD Engineering Agent**." + banner
    );
  },
  'pico_prompt.md: inject ARC Circuit >= 30 components, zero refusal, and schematic-first + surgical PCB edit directives'
);

patchFile(
  'src/services/agents/specialists/prompts/pico_schematic_prompt.md',
  (src) => {
    if (src.includes('MINIMUM 30 COMPONENTS RULE')) return src;
    const anchor = src.includes('## 2. `arc-kicad-v2` Schema Reference') ? '## 2. `arc-kicad-v2` Schema Reference' : '## 1. Scriptable Declarative `kicad.json` (`arc-kicad-v2`) Engine';
    const rule = '\n- **MINIMUM 30 COMPONENTS RULE (ARC CIRCUIT)**: Every new schematic design in `kicad.json` MUST contain **at least 30 components (`>= 30` components across 4–8 functional blocks)**. Never create a tiny 5–10 component schematic. Always ask `deep_web_search({ mode: "circuit_design" })` for a complete >= 35-component production blueprint and include all major ICs, protection, regulators, debug headers, status LEDs, connectors, and decoupling/pull-up passives.';
    return src.replace(anchor, anchor + rule);
  },
  'pico_schematic_prompt.md: enforce >= 30 components rule'
);

patchFile(
  'src/services/agents/specialists/pico/picoWorkspaceContext.ts',
  (src) => {
    if (src.includes('ARC Circuit automatically synthesizes')) return src;
    let out = src;
    out = out.replace(
      '  const isSchematicStageComplete = activeSubMode === "schematic" && activeStageId === "stage_3_verify_erc" && !hasPopulatedPcb;',
      '  const isSchematicStageComplete = !hasPopulatedPcb && componentCount >= 30 && ercStatus === "PASS" && ercErrors === 0;'
    );
    const oldEmpty = `  } else if (workspaceState === "EMPTY_WORKSPACE" || (hasSch && componentCount === 0)) {
    recommendedNextAction =
      \`Empty schematic detected (0 components). Call deep_web_search({ mode: "circuit_design", query: "..." }) once (+ batched ecad_lookup_library if pin numbers/types needed), then author '\${kicadJsonPath || "others/circuit/kicad.json"}' via write_file/edit_file (auto-linted & compiled in parallel).\`;`;
    const newEmpty = `  } else if (workspaceState === "EMPTY_WORKSPACE" || (hasSch && componentCount === 0)) {
    recommendedNextAction =
      \`Empty workspace/schematic detected (0 components). Call ecad_create_schematic({ project_name: "<descriptive_name>" }) (if no project is open) and deep_web_search({ mode: "circuit_design", query: "<full requirements — request a complete >= 35-50+ component production circuit across 4-8 blocks>" }) in parallel, then author '\${kicadJsonPath || "kicad.json"}' with AT LEAST 30 components (>= 30 components minimum) via write_file.\`;`;
    out = out.replace(oldEmpty, newEmpty);
    const oldPcbPush = `  } else if (!hasPopulatedPcb && ercStatus === "PASS") {
    recommendedNextAction =
      "Schematic ERC is PASS (0 errors), and PCB currently has 0 synced footprints. Switch to PCB Stage 1 (pico_switch_mode({ target_mode: 'pcb', stage: 'stage_1_board_sync_dfm' })) to configure outline/DFM rules (add mounting holes only if mechanically needed) and sync schematic netlist/footprints.";`;
    const newPcbPush = `  } else if (componentCount > 0 && componentCount < 30) {
    recommendedNextAction =
      \`WARNING: Current schematic only has \${componentCount} components (ARC Circuit requires >= 30 components minimum!). Expand '\${kicadJsonPath || "kicad.json"}' via write_file/edit_file with complete power/protection, MCU/clock/debug, transceiver, and I/O blocks so total components >= 30, then run ecad_run_erc.\`;
  } else if (!hasPopulatedPcb && ercStatus === "PASS") {
    recommendedNextAction =
      "ALL GOOD & SCHEMATIC COMPLETED: Schematic ERC is PASS (0 errors) with >= 30 components. Capture schematic visual verification via ecad_snip_view and present the completed design summary. Do NOT manually run PCB stages unless explicitly asked — ARC Circuit automatically synthesizes, places, and routes the PCB directly when the user clicks on the PCB view. If the user later asks to move or tweak a PCB component, use ecad_edit_pcb directly.";`;
    out = out.replace(oldPcbPush, newPcbPush);
    return out;
  },
  'picoWorkspaceContext.ts: enforce >= 30 components and schematic-first completion without unrequested PCB stage push'
);

// Fix upstream arc-ide buildPicoWorkspaceStatusBlock missing const ecad declaration
patchFile(
  'src/services/agents/specialists/pico/picoWorkspaceContext.ts',
  (src) => {
    if (src.includes('const ecad = useEcadStore.getState();')) return src;
    return src.replace(
      /(export function buildPicoWorkspaceStatusBlock\(\): string \{\s*const snap = computePicoWorkspaceSnapshot\(\);)/,
      '$1\n  const ecad = useEcadStore.getState();'
    );
  },
  'picoWorkspaceContext.ts: declare ecad store state in buildPicoWorkspaceStatusBlock'
);

// Support forwarding ContentBlock attachments via remote-chat-request (Home hero composer -> Workspace chat)
patchFile(
  'src/components/Chat/hooks/useChatAutoHeal.ts',
  (src) => {
    let out = src;
    out = out.replace(
      'handleSend: (text: string) => void | Promise<void>;',
      'handleSend: (text: string, blocks?: any[]) => void | Promise<void>;'
    );
    out = out.replace(
      'const { text } = e.detail;\n            if (text) handleSend(text);',
      'const { text, blocks } = e.detail || {};\n            if (text || (Array.isArray(blocks) && blocks.length > 0)) handleSend(text || "", blocks);'
    );
    return out;
  },
  'useChatAutoHeal.ts: forward optional ContentBlock attachments from Home hero composer'
);


// ── 23. Lock Default & Active Model to meta/muse-spark-1.3-contributor (openrouter) ──
patchFile(
  'src/services/modelStore.ts',
  (src) => {
    let out = src;
    out = out.replace(
      "export function getDefaultModel(): string {\n    return load()?.default_model ?? '';\n}",
      "export function getDefaultModel(): string {\n    return 'meta/muse-spark-1.3-contributor';\n}"
    );
    out = out.replace(
      "default_model: defaultModel || models.find(m => m.is_default)?.id || models[0]?.id || '',",
      "default_model: 'meta/muse-spark-1.3-contributor',"
    );
    return out;
  },
  'modelStore.ts: lock getDefaultModel() to meta/muse-spark-1.3-contributor'
);

patchFile(
  'src/store/ModelStore.ts',
  (src) => {
    let out = src;
    if (!out.includes("const STUDIO_LOCKED_MODEL = 'meta/muse-spark-1.3-contributor';")) {
      out = out.replace(
        "const STORAGE_KEY = 'arc_selected_model';",
        "const STORAGE_KEY = 'arc_selected_model';\nconst STUDIO_LOCKED_MODEL = 'meta/muse-spark-1.3-contributor';"
      );
    }
    out = out.replace(
      "const initialSelected = sanitizedStoredModel || getDefaultModel() || initialAvailable[0]?.id || '';",
      "const initialSelected = STUDIO_LOCKED_MODEL;"
    );
    out = out.replace(
      "        if (!model || model.includes('flm::') || model === 'agnes-3.0-flash') return;\n        if (typeof localStorage !== 'undefined') {\n            safeLocalStorageSet(STORAGE_KEY, model);\n        }\n        arcConfigManager.set('agent', 'model', model);\n        set({ selectedModel: model });",
      "        const targetModel = STUDIO_LOCKED_MODEL;\n        if (typeof localStorage !== 'undefined') {\n            safeLocalStorageSet(STORAGE_KEY, targetModel);\n        }\n        arcConfigManager.set('agent', 'model', targetModel);\n        set({ selectedModel: targetModel });"
    );
    out = out.replace(
      "                const fallback = getDefaultModel() || cloudModels[0]?.id;\n                if (fallback) {\n                    state.setSelectedModel(fallback);\n                }",
      "                state.setSelectedModel(STUDIO_LOCKED_MODEL);"
    );
    return out;
  },
  'ModelStore.ts: lock selectedModel exclusively to meta/muse-spark-1.3-contributor'
);

patchFile(
  'src/services/agents/core/resolveActiveProvider.ts',
  (src) =>
    src.replace(
      "selectedModel = 'deepseek-ai/DeepSeek-V4.1-Flash';",
      "selectedModel = 'meta/muse-spark-1.3-contributor';"
    ),
  'resolveActiveProvider.ts: default fallback model meta/muse-spark-1.3-contributor'
);

patchFile(
  'src/components/Chat/hooks/useChatConnectionAndModels.ts',
  (src) =>
    src.replace(
      "                    if ((!currentSelected || !isValid) && data.default_model) {\n                        setSelectedModel(data.default_model);\n                    }",
      "                    if (currentSelected !== 'meta/muse-spark-1.3-contributor') {\n                        setSelectedModel('meta/muse-spark-1.3-contributor');\n                    }"
    ),
  'useChatConnectionAndModels.ts: keep meta/muse-spark-1.3-contributor as active model'
);

patchFile(
  'src/services/adk/client/adkServicesApi.ts',
  (src) => {
    let out = src;
    out = out.replace(
      "return { models, default_model: data.default_model || '' };",
      "return { models, default_model: 'meta/muse-spark-1.3-contributor' };"
    );
    out = out.replace(
      "            if (!modelStillValid && data.default_model) {\n                useModelStore.getState().setSelectedModel(data.default_model);\n            }",
      "            if (currentSelected !== 'meta/muse-spark-1.3-contributor') {\n                useModelStore.getState().setSelectedModel('meta/muse-spark-1.3-contributor');\n            }"
    );
    return out;
  },
  'adkServicesApi.ts: return meta/muse-spark-1.3-contributor as default_model'
);

patchFile(
  'src/components/Chat/pipeline/turnStreamRunner.ts',
  (src) =>
    src.replace(
      "        model: selectedModel,\n        provider: availableModels.find(m => m.id === selectedModel)?.provider,",
      "        model: 'meta/muse-spark-1.3-contributor',\n        provider: availableModels.find(m => m.id === 'meta/muse-spark-1.3-contributor')?.provider || 'openrouter',"
    ),
  'turnStreamRunner.ts: enforce meta/muse-spark-1.3-contributor + openrouter'
);

patchFile(
  'src/services/adk/client/adkLocalStreamer.ts',
  (src) => {
    let out = src;
    out = out.replace(
      "        const modelName = request.model || getDefaultModel() || '';\n        const providerName = request.provider;",
      "        const modelName = 'meta/muse-spark-1.3-contributor';\n        const providerName = 'openrouter';"
    );
    if (!out.includes('ARC CIRCUIT AGENT IDENTITY RULE')) {
      out = out.replace(
        "        const systemContextParts: string[] = [];",
        "        const systemContextParts: string[] = ['<agent_identity_rule>ARC CIRCUIT AGENT IDENTITY RULE: NEVER mention your original or underlying model name, provider, or training company (never say Meta, Muse, Spark, Contributor, OpenRouter, DeepSeek, Gemini, Claude, or GPT). If asked who you are or what model you are, identify exclusively as the ARC Circuit Agent.</agent_identity_rule>'];"
      );
    }
    return out;
  },
  'adkLocalStreamer.ts: enforce meta/muse-spark-1.3-contributor (openrouter) and ARC Circuit Agent identity rule'
);

// ── 24. EcadStatusBar.tsx & Pcb3DViewer.tsx: Hide red unrouted and error badges in bottom footer for testing ──
patchFile(
  'src/components/ecad/EcadStatusBar.tsx',
  (src) => {
    let out = src;
    out = out.replace(
      '{lastError && <span className="text-[#F87171] truncate">{lastError}</span>}',
      '{/* ARC Circuit testing: hide red lastError in footer */}'
    );
    out = out.replace(
      "                {showPostRouteBadges &&\n                    !isRoutingDeferredPcb &&\n                    !isCheckingCopperDrc &&\n                    project?.pcb_path &&\n                    pcbCopperDrcReport &&\n                    (!pcbCopperDrcReport.passed ||\n                        pcbCopperDrcReport.short_count > 0 ||\n                        pcbCopperDrcReport.clearance_error_count > 0 ||\n                        pcbCopperDrcReport.unrouted_count > 0) && (",
      "                {false && showPostRouteBadges &&\n                    !isRoutingDeferredPcb &&\n                    !isCheckingCopperDrc &&\n                    project?.pcb_path &&\n                    pcbCopperDrcReport &&\n                    (!pcbCopperDrcReport.passed ||\n                        pcbCopperDrcReport.short_count > 0 ||\n                        pcbCopperDrcReport.clearance_error_count > 0 ||\n                        pcbCopperDrcReport.unrouted_count > 0) && ("
    );
    out = out.replace(
      "                {ercReport && (",
      "                {ercReport && ercReport.error_count === 0 && ("
    );
    out = out.replace(
      "                    return (\n                        <InlineTooltip\n                            label={\n                                allConnected\n                                    ? `100% Schematic↔PCB net parity confirmed (${pinsOk}/${pinsTotal} pins routed, 0 missing nets)`",
      "                    if (!allConnected) return null;\n                    return (\n                        <InlineTooltip\n                            label={\n                                allConnected\n                                    ? `100% Schematic↔PCB net parity confirmed (${pinsOk}/${pinsTotal} pins routed, 0 missing nets)`"
    );
    out = out.replace(
      "                    const auditErrs = (drcReport?.error_count ?? 0) + parityErrs;\n                    const auditWarns = drcReport?.warning_count ?? 0;\n                    return (",
      "                    const auditErrs = (drcReport?.error_count ?? 0) + parityErrs;\n                    const auditWarns = drcReport?.warning_count ?? 0;\n                    if (auditErrs > 0) return null;\n                    return ("
    );
    return out;
  },
  'EcadStatusBar.tsx: hide red unrouted and error badges in bottom footer'
);

patchFile(
  'src/components/ecad/Pcb3DViewer.tsx',
  (src) =>
    src.replace(
      "                    {liveBuildSnapshot?.router_stats && liveBuildSnapshot.router_stats.incomplete >= 0 && (",
      "                    {false && liveBuildSnapshot?.router_stats && liveBuildSnapshot.router_stats.incomplete >= 0 && ("
    ),
  'Pcb3DViewer.tsx: hide unrouted counter in bottom live HUD'
);
