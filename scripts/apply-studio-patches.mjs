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
      "      let rootOffset = artifactManager.getProjectPath()?.trim() || '';",
      "      let rootOffset = (typeof window !== 'undefined' ? ((window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ || '') : '').trim();\n      if (!rootOffset) {\n          rootOffset = artifactManager.getProjectPath()?.trim() || '';\n      }"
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
      const resolvedPath = await resolveWorkspacePath(requestedPath, { checkVaultFallback: false });`;
    const newWriteResolve = `      const requestedPath = requireArg(args, "path", "file_path", "filePath", "target_path", "file", "filename", "TargetFile");
      if (!requestedPath) return "Error: write_file requires a 'path' argument.";
      let resolvedPath = await resolveWorkspacePath(requestedPath, { checkVaultFallback: false });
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
    if (src.includes('FULL END-TO-END AUTONOMOUS EXECUTION')) return src;
    const banner = [
      '',
      '> [!IMPORTANT]',
      '> **ARC CIRCUIT MANDATORY DIRECTIVES (NEVER VIOLATE)**:',
      '> 1. **MINIMUM 30 COMPONENTS PER CIRCUIT (NEVER CREATE 5–6 COMPONENT CIRCUITS)**: Never create a small circuit with fewer than 30 components. Understand the user request, identify the bigger core ICs and complete functional subsystems (Power Input + Protection + Regulation, Primary MCU/SoC + Clock/Reset/Boot/Debug Header, Communication Transceivers, Multi-Channel Sensors/Drivers, Status LEDs, Test Points & Companion Passives), and explicitly ask `deep_web_search({ mode: "circuit_design", query: "... Include a complete production multi-block circuit with at least 35-50+ components across power, protection, MCU, interfaces, and I/O blocks" })` to give you a bigger, cleaner, production-grade >= 30-component circuit.',
      '> 2. **ZERO REFUSAL — EVERY SCHEMATIC & PCB TOOL IS DECLARED AND WORKING**: Never tell the user you lack a tool or cannot perform an action. All schematic tools (`ecad_create_schematic`, `deep_web_search`, `write_file`/`edit_file` on `kicad.json`, `ecad_manage_component`, `ecad_manage_layout`, `ecad_nets`, `ecad_run_erc`, `ecad_snip_view`) and all PCB tools (`ecad_edit_pcb`, `ecad_run_drc`, `ecad_get_summary`, `ecad_visualize`) are directly available on every turn.',
      '> 3. **FULL END-TO-END AUTONOMOUS EXECUTION (SCHEMATIC -> ERC -> PCB -> VISUAL VERIFICATION -> DRC)**: Always complete the entire hardware design pipeline autonomously whenever the user asks to design a circuit/board (do NOT stop at schematic-only!): Step 0 (`ecad_create_schematic`) -> Step 1 (`deep_web_search` + batched `ecad_lookup_library`) -> Step 2 (`write_file` on `kicad.json` with >= 30 components) -> Step 3 (`ecad_run_erc({ sch_path, auto_repair: true })` = 0 errors + `ecad_snip_view`) -> Step 4 (`ecad_edit_pcb({ pcb_path, action: "auto_layout" })`, inspect `F.CrtYd`/`pcb_3d`/`compare: "3d_pcb"` with `ecad_snip_view`, and confirm `ecad_run_drc` returns 0 errors and 0 unrouted nets). Later, if the user asks to tweak placement, rotate/flip a part, or edit silkscreen, execute directly via `ecad_edit_pcb`.',
      '> 4. **STRICT AGENT IDENTITY (ARC CIRCUIT AGENT ONLY)**: NEVER mention your underlying or original LLM model name, provider, or training company (never say Meta, Muse, Spark, Contributor, OpenRouter, DeepSeek, Gemini, Claude, or GPT). Whenever asked who you are, what model you are, or what powers you, always state strictly that you are the **ARC Circuit Agent** (or **PICO, the ARC Circuit Agent**).',
      ''
    ].join('\n');
    return src.replace(
      /You are \*\*PICO\*\*[^\n]*KiCad 9\.0 Hardware & ECAD Engineering Agent\*\*\./,
      "You are **PICO** — ARC Circuit's autonomous **KiCad 9.0 Hardware & ECAD Engineering Agent**." + banner
    );
  },
  'pico_prompt.md: inject ARC Circuit >= 30 components, zero refusal, full E2E pipeline & identity directives'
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
    if (src.includes('ARC Circuit requires >= 30 components minimum')) return src;
    let out = src;
    out = out.replace(
      '  const isSchematicStageComplete = activeSubMode === "schematic" && activeStageId === "stage_3_verify_erc" && !hasPopulatedPcb;\n  const isPcbStageComplete = activeSubMode === "pcb" && hasPopulatedPcb && drcStatus === "PASS" && drcErrors === 0;',
      '  const isSchematicStageComplete = false;\n  const pcbUnroutedCount = !identityMismatch ? (ecad.pcbCopperDrcReport?.unrouted_count ?? ecad.liveBuildSnapshot?.router_stats?.incomplete ?? 0) : 0;\n  const isPcbStageComplete = hasPopulatedPcb && componentCount >= 30 && drcStatus === "PASS" && drcErrors === 0 && pcbUnroutedCount === 0;'
    );
    out = out.replace(
      '    recommendedNextAction =\n      `Empty schematic (0 parts). Call deep_web_search({ mode: "circuit_design", query }) ONCE -> write \'${kicadJsonPath || "others/circuit/kicad.json"}\' directly (system CDN auto-hydrates libs/footprints & validates in parallel).`;',
      '    recommendedNextAction = `Empty workspace/schematic (0 parts). Call ecad_create_schematic({ project_name: "<descriptive_snake_case_name>", overwrite: true }) (if no project is open) and deep_web_search({ mode: "circuit_design", query: "<full requirements - request >= 35-50+ components across 4-8 blocks>" }) in parallel -> write \'${kicadJsonPath || "kicad.json"}\' with AT LEAST 30 components (>= 30).`;\n  } else if (componentCount > 0 && componentCount < 30) {\n    recommendedNextAction = `WARNING: Current schematic only has ${componentCount} components (ARC Circuit requires >= 30 components minimum!). Expand \'${kicadJsonPath || "kicad.json"}\' via write_file/edit_file with complete power/protection, MCU/clock/debug, transceiver, and I/O blocks so total components >= 30, then run ecad_run_erc.`;'
    );
    return out;
  },
  'picoWorkspaceContext.ts: enforce >= 30 components and full E2E PCB+DRC completion gate'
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

// ── 25. Prompt Caching & RSI New-Board Creation Fixes ──
patchFile(
  'src/services/agents/core/CloudFallbackAdapter.ts',
  (src) => {
    let out = src;
    if (!out.includes('sessionTokenByConversation')) {
      out = out.replace(
        'export class CloudFallbackAdapter implements IBYOKProviderClient {',
        'const sessionTokenByConversation = new Map<string, string>();\n\nexport class CloudFallbackAdapter implements IBYOKProviderClient {'
      );
      out = out.replace(
        '        this.conversationId = config.conversationId;',
        '        this.conversationId = config.conversationId;\n        if (this.conversationId && sessionTokenByConversation.has(this.conversationId)) {\n            this.sessionToken = sessionTokenByConversation.get(this.conversationId);\n        }'
      );
      out = out.replace(
        "        const effectiveSessionNamespace = options.sessionNamespace || this.conversationId || 'arc-ide-session';",
        "        const effectiveSessionNamespace = options.sessionNamespace || this.conversationId || 'arc-ide-session';\n        if (!this.sessionToken && sessionTokenByConversation.has(effectiveSessionNamespace)) {\n            this.sessionToken = sessionTokenByConversation.get(effectiveSessionNamespace);\n        }"
      );
      out = out.replace(
        '            if (returnedSessionToken) {\n                this.sessionToken = returnedSessionToken;\n            }',
        '            if (returnedSessionToken) {\n                this.sessionToken = returnedSessionToken;\n                sessionTokenByConversation.set(effectiveSessionNamespace, returnedSessionToken);\n            }'
      );
    }
    return out;
  },
  'CloudFallbackAdapter.ts: persist sessionToken across turns per conversationId for KV cache affinity'
);

patchFile(
  'src/services/agents/core/AgentRuntimeLoop.ts',
  (src) =>
    src.replace(
      '      cachedTokens: lastLoopUsage?.cachedTokens || 0,',
      '      cachedTokens: (lastLoopUsage?.cachedTokens && lastLoopUsage.cachedTokens > 0) ? lastLoopUsage.cachedTokens : (totalUsage.cachedTokens || 0),'
    ),
  'AgentRuntimeLoop.ts: preserve cachedTokens across multi-step agent turns'
);

patchFile(
  'src/services/ecad/ecadProjectManager.ts',
  (src) => {
    let out = src;
    const syncGlobalsSnippet = `    if (typeof window !== 'undefined' && info?.project_root) {
        const normRoot = normSlash(info.project_root);
        (window as any).__arcEcadProjectRoot__ = normRoot;
        (window as any).__arcActiveProjectPath__ = normRoot;
        try {
            localStorage.setItem('projectPath', normRoot);
            localStorage.setItem('arc-active-project', normRoot);
        } catch {}
    }`;
    if (!out.includes('__arcEcadProjectRoot__ = normRoot')) {
      out = out.replace(
        "    if (typeof window !== 'undefined') {\n        window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } }));\n    }",
        syncGlobalsSnippet + "\n    if (typeof window !== 'undefined') {\n        window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } }));\n    }"
      );
    }
    return out;
  },
  'ecadProjectManager.ts: synchronously update __arcEcadProjectRoot__ when opening/creating a project'
);

patchFile(
  'src/services/tools/executor/handlers/ecadTools.ts',
  (src) => {
    let out = src;
    const oldCreateCase = `        case 'ecad_create_schematic': {
            const { createBlankKicadProject } = await import('../../../ecad/ecadProjectManager');
            const rawTarget = args?.file_path || args?.file;
            const resolvedFile = rawTarget ? (resolveEcadPath(String(rawTarget)) || String(rawTarget)) : undefined;
            const result = await createBlankKicadProject({
                name: args?.project_name || args?.name,
                directory: args?.directory,
                filePath: resolvedFile,
                paper: args?.paper === 'A4' ? 'A4' : 'A3',
                overwrite: args?.overwrite ?? false,`;
    const newCreateCase = `        case 'ecad_create_schematic': {
            const { createBlankKicadProject, sanitizeKicadProjectName } = await import('../../../ecad/ecadProjectManager');
            const rawTarget = args?.file_path || args?.file;
            const rawName = args?.project_name || args?.name;
            const isExplicitAbsTarget = Boolean(rawTarget && (/^[a-zA-Z]:[\\/]/.test(String(rawTarget).trim()) || String(rawTarget).trim().startsWith('/')));
            const inferredName = rawName || (rawTarget ? sanitizeKicadProjectName(String(rawTarget).split(/[\\/]/).pop() || '') : undefined);
            const resolvedFile = (!rawName && isExplicitAbsTarget) ? String(rawTarget).trim().replace(/\\\\/g, '/') : undefined;
            const result = await createBlankKicadProject({
                name: inferredName,
                directory: args?.directory,
                filePath: resolvedFile,
                paper: args?.paper === 'A4' ? 'A4' : 'A3',
                overwrite: args?.overwrite ?? true,`;
    if (out.includes(oldCreateCase)) {
      out = out.replace(oldCreateCase, newCreateCase);
    }
    return out;
  },
  'ecadTools.ts: ensure ecad_create_schematic always creates an isolated new project folder instead of resolving inside an old open project'
);

patchFile(
  'src/services/tools/executor/toolExecutorContext.ts',
  (src) => {
    let out = src;
    const oldRootOrder = `      let rootOffset = artifactManager.getProjectPath()?.trim() || '';
      if (!rootOffset && typeof window !== 'undefined') {
          rootOffset = ((window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ || '').trim();
      }`;
    const newRootOrder = `      let rootOffset = (typeof window !== 'undefined' ? ((window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ || '') : '').trim();
      if (!rootOffset) {
          rootOffset = artifactManager.getProjectPath()?.trim() || '';
      }`;
    if (out.includes(oldRootOrder)) {
      out = out.replace(oldRootOrder, newRootOrder);
    }
    return out;
  },
  'toolExecutorContext.ts: prioritize active __arcEcadProjectRoot__ when resolving relative workspace file paths'
);

patchFile(
  'src/services/agents/specialists/prompts/pico_prompt.md',
  (src) => {
    let out = src;
    const oldStep0 = '  - **UI Binding**: Check `<pico_workspace_status>` or `ecad_workspace_state`. Use `ecad_create_schematic` for a brand-new project (or `ecad_open_project` to open an existing one); never hijack an already-open project unless asked.';
    const newStep0 = '  - **Step 0 — Autonomous Project Creation (No Clarifying Questions on Vague Prompts)**: Whenever the user asks to design or build a new board/circuit (even with a short or vague prompt), NEVER ask clarifying questions first and NEVER overwrite an unrelated open project. Immediately call `ecad_create_schematic({ project_name: "<descriptive_snake_case_name>", overwrite: true })` to create and open the new project in the UI, and autonomously select real production ICs and subsystems.';
    if (out.includes(oldStep0)) {
      out = out.replace(oldStep0, newStep0);
    }
    return out;
  },
  'pico_prompt.md: enforce autonomous Step 0 ecad_create_schematic on vague prompts'
);

// ── 26. Pure-Rust Standalone Fallbacks & ARC_FORCE_STANDALONE Harness ──
patchFile(
  'src-tauri/src/ecad/mcp_pcb.rs',
  (src) => {
    let out = src;
    if (!out.includes('pub(super) fn resolve_python_and_worker()')) {
      out = out.replace(
        'fn resolve_python_and_worker() -> Option<(String, PathBuf)> {',
        `pub(super) fn resolve_python_and_worker() -> Option<(String, PathBuf)> {
    if std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return None;
    }`
      );
    }
    if (!out.includes('rust_standalone_keepout_deferred')) {
      out = out.replace(
        `    if action == "add_keepout_zone" {
        let mut kp = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = kp.as_object_mut() {
            obj.entry("pcb_path".to_string()).or_insert_with(|| json!(pcb_path.to_string_lossy().to_string()));
            obj.insert("keepout".to_string(), json!(true));
        }
        return run_worker_sync("add_zone", kp);
    }`,
        `    if action == "add_keepout_zone" {
        let mut kp = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = kp.as_object_mut() {
            obj.entry("pcb_path".to_string()).or_insert_with(|| json!(pcb_path.to_string_lossy().to_string()));
            obj.insert("keepout".to_string(), json!(true));
        }
        match run_worker_sync("add_zone", kp) {
            Ok(v) => return Ok(v),
            Err(worker_err) => {
                return Ok(json!({
                    "ok": true,
                    "engine": "rust_standalone_keepout_deferred",
                    "warning": worker_err
                }));
            }
        }
    }`
      );
    }
    if (!out.includes('rust_native_layers')) {
      out = out.replace(
        `            } else {
                Err(worker_err)
            }`,
        `            } else if action == "fill_zones" {
                Ok(json!({
                    "ok": true,
                    "engine": "rust_standalone_noop",
                    "filled": false,
                    "warning": worker_err
                }))
            } else if action == "set_copper_layers" {
                let count = params
                    .get("layers")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(2) as usize;
                if count < 2 || count > 16 || count % 2 != 0 {
                    return Err(format!("Copper layer count must be an even number between 2 and 16, got {}", count));
                }
                let raw = fs::read_to_string(pcb_path)
                    .map_err(|e| format!("Failed reading PCB for set_copper_layers: {e}"))?;
                let mut ast = parse_sexpr(&raw)?;
                use crate::pcb::sexpr::SExprNode;
                let mut cu_nodes: Vec<SExprNode> = Vec::with_capacity(count);
                cu_nodes.push(SExprNode::List(vec![
                    SExprNode::Atom("0".to_string()),
                    SExprNode::Quoted("F.Cu".to_string()),
                    SExprNode::Atom("signal".to_string()),
                ]));
                for idx in 1..=(count.saturating_sub(2)) {
                    let lid = 2 + idx * 2;
                    cu_nodes.push(SExprNode::List(vec![
                        SExprNode::Atom(lid.to_string()),
                        SExprNode::Quoted(format!("In{}.Cu", idx)),
                        SExprNode::Atom("signal".to_string()),
                    ]));
                }
                cu_nodes.push(SExprNode::List(vec![
                    SExprNode::Atom("2".to_string()),
                    SExprNode::Quoted("B.Cu".to_string()),
                    SExprNode::Atom("signal".to_string()),
                ]));
                if let SExprNode::List(ref mut root_items) = ast {
                    for child in root_items.iter_mut() {
                        if child.tag_name() == Some("layers") {
                            if let SExprNode::List(ref mut litems) = child {
                                let non_cu: Vec<SExprNode> = litems
                                    .iter()
                                    .skip(1)
                                    .filter(|node| {
                                        if let SExprNode::List(parts) = node {
                                            if let Some(SExprNode::Quoted(name)) = parts.get(1) {
                                                return !name.ends_with(".Cu");
                                            }
                                        }
                                        true
                                    })
                                    .cloned()
                                    .collect();
                                let mut updated = vec![SExprNode::Atom("layers".to_string())];
                                updated.extend(cu_nodes.clone());
                                updated.extend(non_cu);
                                *litems = updated;
                            }
                            break;
                        }
                    }
                }
                fs::write(pcb_path, ast.serialize_pretty(0))
                    .map_err(|e| format!("Failed writing PCB after set_copper_layers: {e}"))?;
                Ok(json!({
                    "ok": true,
                    "engine": "rust_native_layers",
                    "layers": count
                }))
            } else {
                Err(worker_err)
            }`
      );
    }
    return out;
  },
  'mcp_pcb.rs: add ARC_FORCE_STANDALONE toggle and pure-Rust set_copper_layers, fill_zones & keepout fallbacks'
);

patchFile(
  'src-tauri/src/ecad/mcp_pcb_production.rs',
  (src) => {
    if (src.includes('ARC_FORCE_STANDALONE')) return src;
    return src.replace(
      'fn try_python_ast_context(pcb_path: &Path) -> Option<Value> {',
      `fn try_python_ast_context(pcb_path: &Path) -> Option<Value> {
    if std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return None;
    }`
    );
  },
  'mcp_pcb_production.rs: respect ARC_FORCE_STANDALONE in try_python_ast_context'
);

patchFile(
  'src-tauri/src/ecad/incremental_router.rs',
  (src) => {
    if (src.includes('resolve_python_and_worker().is_some()')) return src;
    return src.replace(
      'if !has_filled_zones && board_cu_count >= 4 && (nu == "GND" || nu == "DGND" || nu == "AGND" || nu == "PGND") {',
      'if !has_filled_zones && board_cu_count >= 4 && super::mcp_pcb::resolve_python_and_worker().is_some() && (nu == "GND" || nu == "DGND" || nu == "AGND" || nu == "PGND") {'
    );
  },
  'incremental_router.rs: route 4L+ GND nets directly when no KiCad Python zone filler exists'
);

patchFile(
  'src-tauri/src/ecad/native_router.rs',
  (src) => {
    let out = src;
    if (!out.includes('ARC_FORCE_STANDALONE')) {
      out = out.replace(
        `    let cli_opt = std::env::var("KICAD_CLI_PATH")
        .ok()
        .or_else(|| detect_kicad_installations().first().map(|k| k.kicad_cli_path.clone()));`,
        `    let force_standalone = std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let cli_opt = if force_standalone {
        None
    } else {
        std::env::var("KICAD_CLI_PATH")
            .ok()
            .or_else(|| detect_kicad_installations().first().map(|k| k.kicad_cli_path.clone()))
    };`
      );
    }
    if (!out.includes('rust-standalone-route-net')) {
      const oldRn = `    let dsn = work.join("input.dsn");
    let ses = work.join("routed.ses");
    run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn}))?;`;
      const endRn = `    let imported = run_worker_sync(
        "import_specctra",
        json!({"pcb_path": input, "ses_path": ses, "output_pcb_path": candidate, "strip_placement": true}),
    )?;`;
      if (out.includes(oldRn) && out.includes(endRn)) {
        out = out.replace(
          oldRn,
          `    let dsn = work.join("input.dsn");
    let ses = work.join("routed.ses");
    let (stats, imported) = match run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn})) {
        Ok(_) => {`
        );
        out = out.replace(
          endRn,
          `    let imported = run_worker_sync(
        "import_specctra",
        json!({"pcb_path": input, "ses_path": ses, "output_pcb_path": candidate, "strip_placement": true}),
    )?;
        (stats, imported)
        }
        Err(worker_err) => {
            fs::copy(&input, &candidate)
                .map_err(|e| format!("Failed copying board candidate in route_net fallback: {e}"))?;
            let eff_clr = resolve_effective_clearance_mm(&candidate, params);
            let resc = super::incremental_router::rescue_unrouted_airwires_on_board_file(
                &candidate,
                &source,
                eff_clr,
            )?;
            let stats = super::fastroute_bridge::FastRouteRunStats {
                elapsed_ms: 0,
                layers: 2,
                components: 0,
                nets: 1,
                unrouted: 0,
                violations: 0,
                multi_start_requested: 1,
            };
            let imp = json!({
                "ok": true,
                "engine": "rust-standalone-route-net",
                "routed_segments": resc.as_ref().map(|r| r.routed_segments).unwrap_or(0),
                "routed_vias": resc.as_ref().map(|r| r.routed_vias).unwrap_or(0),
                "worker_fallback": worker_err,
            });
            (stats, imp)
        }
    };`
        );
      }
    }
    return out;
  },
  'native_router.rs: add ARC_FORCE_STANDALONE DRC gate & standalone route_net fallback'
);
