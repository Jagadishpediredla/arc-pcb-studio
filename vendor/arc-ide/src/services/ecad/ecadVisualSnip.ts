/**
 * ecadVisualSnip.ts — Low-Token Schematic & PCB Targeted Visual Snipping Engine
 *
 * Purpose-built for PICO visual verification with minimal token overhead:
 *   - mode "sheet"     -> Full schematic sheet (or specific multi-sheet index/name)
 *   - mode "block"     -> Tight zoom & snip of a single functional block by name/ID/number
 *                         (works on BOTH newly synthesized AND user-uploaded schematics!)
 *   - mode "component" -> Tight zoom & snip around a specific component ref (e.g. U1, J1)
 *                         with configurable surrounding context (schematic OR PCB 2D/3D)
 *   - mode "board"     -> Clean PCB 2D / 3D board or layer snip
 *
 * Returns compact JSON metadata + native `__arc_tool_image__` pixel payload (zero DOM tree bloat).
 */

import { invoke } from '@tauri-apps/api/core';
import { runSnipUi } from '../tools/executor/mcp/uiNavCapture';
import { useEcadStore } from '../../stores/ecadStore';
import { recordPcbVisualCheck } from '../agents/specialists/pico/pcb/pcbStageGatekeeper';

export interface EcadSnipViewArgs {
    file?: string;
    sch_path?: string;
    pcb_path?: string;
    mode?: 'sheet' | 'block' | 'component' | 'board';
    view?: 'schematic' | 'pcb_2d' | 'pcb_3d';
    compare?: '3d_pcb' | 'pcb_layers' | 'off';
    compare_mode?: '3d_pcb' | 'pcb_layers' | 'off';
    left_layer?: string;
    right_layer?: string;
    block?: string;
    ref?: string;
    part_ref?: string;
    part?: string;
    net?: string;
    position_mm?: [number, number];
    offset_mm?: number;
    pan_mm?: [number, number];
    sheet_index?: number;
    sheet_name?: string;
    surroundings?: number;
    surroundings_mm?: number;
    bounds_mm?: [number, number, number, number];
    side?: 'top' | 'bottom' | 'all';
    layers?: string[];
    preset?: string;
    azimuth_deg?: number;
    elevation_deg?: number;
    delta_azimuth_deg?: number;
    delta_elevation_deg?: number;
    zoom?: number;
    rotate_deg?: number;
    flip?: boolean;
    fit?: boolean;
    xray?: boolean;
    spotlight?: boolean;
    show_parts?: boolean;
    focus_violation?: 'drc' | 'erc';
    violation_index?: number;
    capture?: boolean;
    max_width?: number;
    format?: 'webp' | 'jpeg' | 'png';
    silent?: boolean;
    /** Capture up to 6 views/compares/components/layers/3D angles in ONE call. */
    views?: Array<Omit<EcadSnipViewArgs, 'views'>>;
}

interface SnipTargetResolution {
    ok: boolean;
    file: string;
    paper: string;
    paper_mm: [number, number];
    matched_label?: string | null;
    resolved_bounds_mm?: [number, number, number, number] | null;
    available_blocks?: Array<{ title: string; kind: string; bounds_mm: [number, number, number, number] }>;
}

async function resolveSchematicTargetBounds(
    filePath: string,
    block?: string,
    ref?: string,
    surroundingsMm?: number
): Promise<SnipTargetResolution | null> {
    if (!filePath) return null;
    try {
        return await invoke<SnipTargetResolution>('ecad_inspect_snip_target', {
            file: filePath,
            block: block || null,
            componentRef: ref || null,
            surroundingsMm: surroundingsMm ?? null,
        });
    } catch {
        return null;
    }
}

export async function runEcadSnipView(
    rawArgs: EcadSnipViewArgs & { camera_views?: string[] },
    resolvePath: (p?: string) => string | undefined
): Promise<string> {
    let args: EcadSnipViewArgs = { ...rawArgs };
    if (args.mode && ['pcb_2d', 'pcb_3d', 'schematic'].includes(String(args.mode))) {
        if (!args.view) args.view = args.mode as any;
        args.mode = args.view === 'schematic' ? (args.block ? 'block' : args.ref ? 'component' : 'sheet') : 'board';
    }
    if (!Array.isArray(args.views) && Array.isArray((rawArgs as any).camera_views) && (rawArgs as any).camera_views.length > 0) {
        args.views = (rawArgs as any).camera_views.slice(0, 6).map((preset: string) => ({
            view: args.view || 'pcb_3d',
            preset: String(preset),
        }));
    }
    if (Array.isArray(args.views) && args.views.length > 0) {
        const batch = args.views.slice(0, 6);
        if (useEcadStore.getState().project?.pcb_path) {
            try {
                await useEcadStore.getState().flushRefresh();
            } catch {}
        }
        const { views: _omit, ...sharedDefaults } = args;
        const summaries: Array<Record<string, any>> = [];
        const images: any[] = [];
        for (const item of batch) {
            const merged: EcadSnipViewArgs & { _skipFlush?: boolean } = {
                ...sharedDefaults,
                ...item,
                views: undefined,
                _skipFlush: true,
            };
            const raw = await runEcadSnipView(merged, resolvePath);
            try {
                const parsed = JSON.parse(raw);
                const { __arc_tool_image__, ...meta } = parsed;
                summaries.push(meta);
                if (__arc_tool_image__) images.push(__arc_tool_image__);
            } catch {
                summaries.push({ ok: false, error: raw });
            }
        }
        return JSON.stringify({
            ok: summaries.every((s) => s.ok !== false),
            count: summaries.length,
            views: summaries,
            ...(images.length === 1
                ? { __arc_tool_image__: images[0] }
                : images.length > 1
                  ? { __arc_tool_images__: images }
                  : {}),
        });
    }

    const compareMode = args.compare || args.compare_mode;
    const refTarget = (args.ref || args.part_ref || '').trim();
    const blockTarget = (args.block || '').trim();
    const has3dAngle =
        Boolean(args.preset) ||
        typeof args.azimuth_deg === 'number' ||
        typeof args.elevation_deg === 'number' ||
        typeof args.delta_azimuth_deg === 'number' ||
        typeof args.delta_elevation_deg === 'number' ||
        typeof args.xray === 'boolean' ||
        typeof args.show_parts === 'boolean';

    let violationPosMm: [number, number] | undefined = args.position_mm;
    if (!violationPosMm && args.focus_violation) {
        const st = useEcadStore.getState();
        const idx = Math.max(0, Number(args.violation_index) || 0);
        const list = args.focus_violation === 'erc' ? (st.ercReport?.violations || []) : (st.drcReport?.violations || []);
        const item: any = list[idx];
        const pos = item?.items?.[0]?.pos || item?.pos;
        if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
            violationPosMm = [pos.x, pos.y];
        }
    }

    const inferredView: 'schematic' | 'pcb_2d' | 'pcb_3d' =
        args.view ||
        (compareMode === '3d_pcb'
            ? 'pcb_3d'
            : compareMode === 'pcb_layers'
              ? 'pcb_2d'
              : has3dAngle
                ? 'pcb_3d'
                : args.focus_violation === 'drc'
                  ? 'pcb_2d'
                  : args.focus_violation === 'erc'
                    ? 'schematic'
                    : args.mode === 'board' ||
                        args.pcb_path ||
                        args.side ||
                        (args.layers && args.layers.length > 0) ||
                        Boolean(violationPosMm) ||
                        typeof args.rotate_deg === 'number' ||
                        typeof args.flip === 'boolean'
                      ? 'pcb_2d'
                      : 'schematic');

    if (!(rawArgs as any)?._skipFlush && inferredView !== 'schematic' && useEcadStore.getState().project?.pcb_path) {
        try {
            await useEcadStore.getState().flushRefresh();
        } catch {}
    }

    if (!args.silent && typeof window !== 'undefined') {
        try {
            const { useEcadChoreographyStore } = await import('../../stores/ecad/ecadChoreographyStore');
            void useEcadChoreographyStore.getState().selectTabForAgent(inferredView);
        } catch {}
    }

    const store = useEcadStore.getState();
    const proj = store.project;

    const inferredMode: 'sheet' | 'block' | 'component' | 'board' =
        args.mode ||
        (inferredView !== 'schematic'
            ? refTarget
                ? 'component'
                : 'board'
            : blockTarget
              ? 'block'
              : refTarget
                ? 'component'
                : 'sheet');

    // Resolve target file path
    let targetFile =
        resolvePath(args.file || (inferredView === 'schematic' ? args.sch_path : args.pcb_path)) ||
        (inferredView === 'schematic' ? proj?.root_sch_path : proj?.pcb_path) ||
        undefined;

    // Resolve sheet_index from sheet_name if multi-sheet project
    let sheetIndex = args.sheet_index;
    if (inferredView === 'schematic' && sheetIndex === undefined && args.sheet_name && proj?.sheets.length) {
        const q = args.sheet_name.trim().toLowerCase();
        const idx = proj.sheets.findIndex(sheet => sheet.toLowerCase().includes(q));
        if (idx >= 0) {
            sheetIndex = idx;
            targetFile = proj.sheets[idx];
        }
    }

    // Resolve exact mm bounds from Rust AST for schematic blocks / components
    let resolvedBounds: [number, number, number, number] | undefined = args.bounds_mm;
    let paperMm: [number, number] | undefined;
    let matchedLabel: string | undefined;
    let availableBlocks: string[] | undefined;

    if (inferredView === 'schematic' && targetFile) {
        const res = await resolveSchematicTargetBounds(
            targetFile,
            inferredMode === 'block' ? blockTarget : undefined,
            inferredMode === 'component' ? refTarget : undefined,
            args.surroundings_mm
        );
        if (res?.ok) {
            paperMm = res.paper_mm;
            availableBlocks = (res.available_blocks || []).map((b) => b.title);
            if (!resolvedBounds && res.resolved_bounds_mm) {
                resolvedBounds = res.resolved_bounds_mm;
                matchedLabel = res.matched_label || undefined;
            }
        }
    }

    const normalizedPreset = args.preset
        ? (args.preset.trim().toLowerCase() === 'isometric' ? 'iso' : args.preset.trim().toLowerCase())
        : undefined;
    const resolvedRightLayer =
        args.right_layer ||
        (compareMode === '3d_pcb' ? args.layers?.[0] : compareMode === 'pcb_layers' ? args.layers?.[1] : undefined);
    const resolvedLeftLayer =
        args.left_layer || (compareMode === 'pcb_layers' ? args.layers?.[0] : undefined);

    const effectiveOffsetMm = args.offset_mm ?? args.surroundings_mm;
    const camera: Record<string, any> = { animate: !args.silent && args.capture === false };
    if (compareMode) camera.compare_mode = compareMode;
    if (resolvedLeftLayer) camera.left_layer = resolvedLeftLayer;
    if (resolvedRightLayer) camera.right_layer = resolvedRightLayer;
    if (violationPosMm) camera.position_mm = violationPosMm;
    if (typeof effectiveOffsetMm === 'number') camera.offset_mm = effectiveOffsetMm;
    if (Array.isArray(args.pan_mm) && args.pan_mm.length === 2) camera.pan_mm = args.pan_mm;
    if (typeof args.azimuth_deg === 'number') camera.azimuth_deg = args.azimuth_deg;
    if (typeof args.elevation_deg === 'number') camera.elevation_deg = args.elevation_deg;
    if (typeof args.delta_azimuth_deg === 'number') camera.delta_azimuth_deg = args.delta_azimuth_deg;
    if (typeof args.delta_elevation_deg === 'number') camera.delta_elevation_deg = args.delta_elevation_deg;
    if (typeof args.zoom === 'number') camera.zoom = args.zoom;
    if (typeof args.rotate_deg === 'number') camera.rotate_deg = args.rotate_deg;
    if (typeof args.flip === 'boolean') camera.flip = args.flip;
    if (normalizedPreset) camera.preset = normalizedPreset;

    if (resolvedBounds) {
        camera.bounds_mm = resolvedBounds;
        if (paperMm) camera.paper_mm = paperMm;
    } else if (refTarget) {
        camera.ref = refTarget;
        if (typeof args.surroundings === 'number') camera.surroundings = args.surroundings;
        else if (!compareMode) camera.surroundings = 1.35;
    } else if (violationPosMm) {
        if (typeof args.surroundings === 'number') camera.surroundings = args.surroundings;
    } else if (args.fit === true || (!args.pan_mm && typeof args.delta_azimuth_deg !== 'number' && typeof args.delta_elevation_deg !== 'number' && typeof args.zoom !== 'number' && (inferredMode === 'sheet' || inferredMode === 'board' || Boolean(compareMode)))) {
        camera.fit = true;
    }

    // Camera/view-only control without spending image tokens (capture: false)
    if (args.capture === false) {
        if (!args.silent) {
            const { useEcadStore } = await import('../../stores/ecadStore');
            if (useEcadStore.getState().activeTab !== inferredView) {
                useEcadStore.getState().setActiveTab(inferredView);
                await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
            }
        }
        const { prepareEcadForCapture } = await import('../../components/ecad/ecadCameraBridge');
        const prep = await prepareEcadForCapture({
            file: targetFile,
            tab: inferredView,
            ref: refTarget || undefined,
            part: args.part,
            net: args.net,
            sheet_index: sheetIndex,
            side: args.side,
            layers: compareMode ? undefined : args.layers,
            xray: args.xray,
            spotlight: args.spotlight,
            show_parts: args.show_parts,
            surroundings: args.surroundings,
            compare_mode: compareMode,
            left_layer: resolvedLeftLayer,
            right_layer: resolvedRightLayer,
            position_mm: violationPosMm,
            offset_mm: effectiveOffsetMm,
            pan_mm: args.pan_mm,
            camera,
        });
        return JSON.stringify({
            ok: true,
            captured: false,
            view: prep.tab,
            compare: compareMode || null,
            focused_ref: prep.resolvedRef || undefined,
            position_mm: violationPosMm || undefined,
            camera: prep.telemetry || undefined,
        });
    }

    // Crisp low-token image defaults (1120px for compare so both side-by-side panes stay sharp, 1024px sheet, 896px single)
    const defaultW = compareMode && compareMode !== 'off' ? 1120 : inferredMode === 'sheet' ? 1024 : 896;
    const maxWidth = Math.max(480, Math.min(1440, Number(args.max_width) || defaultW));
    const format = args.format || 'jpeg';

    const raw = await runSnipUi({
        target: 'circuit',
        file: targetFile,
        ecad_tab: inferredView,
        part_ref: !resolvedBounds && refTarget ? refTarget : undefined,
        part: args.part,
        net: args.net,
        sheet_index: sheetIndex,
        side: args.side,
        layers: compareMode ? undefined : args.layers,
        xray: args.xray,
        spotlight: args.spotlight,
        show_parts: args.show_parts,
        surroundings: args.surroundings ?? (!compareMode && inferredMode === 'component' ? 1.35 : undefined),
        compare_mode: compareMode,
        left_layer: resolvedLeftLayer,
        right_layer: resolvedRightLayer,
        position_mm: violationPosMm,
        offset_mm: effectiveOffsetMm,
        pan_mm: args.pan_mm,
        camera,
        max_width: maxWidth,
        format,
        quality: 0.84,
        include_tree: false,
    });

    try {
        const parsed = JSON.parse(raw);
        if (!parsed.ok) {
            return JSON.stringify({
                ok: false,
                mode: inferredMode,
                view: inferredView,
                error: parsed.error || 'Snip capture failed',
                available_blocks: availableBlocks,
            });
        }
        if (inferredView === 'pcb_3d') {
            const presetKey = normalizedPreset || 'iso';
            recordPcbVisualCheck(targetFile, `pcb_3d_${presetKey}`);
        } else if (inferredView === 'pcb_2d') {
            const sideKey = args.side || (args.layers && args.layers.length > 0 ? args.layers.join('+') : 'all');
            recordPcbVisualCheck(targetFile, `pcb_2d_${sideKey}`);
        }
        return JSON.stringify({
            ok: true,
            mode: inferredMode,
            view: inferredView,
            ...(compareMode && compareMode !== 'off' ? { compare: compareMode } : {}),
            target: matchedLabel || blockTarget || refTarget || (violationPosMm ? `[${violationPosMm[0]},${violationPosMm[1]}]mm` : args.sheet_name || 'full_view'),
            bounds_mm: resolvedBounds || null,
            available_blocks: availableBlocks && availableBlocks.length > 0 ? availableBlocks : undefined,
            size: parsed.size || null,
            ...(inferredView === 'schematic' && sheetIndex === undefined && !args.sheet_name && !args.block && !args.ref && proj && proj.sheets.length > 1
                ? {
                    available_sheets: proj.sheets.map((s, idx) => ({ sheet_index: idx, file: s.split(/[\\/]/).pop() || s })),
                    note: 'Captured Sheet 0 (hierarchical root diagram). Pass sheet_index (1..N) or sheet_name to inspect detailed circuit sheets.',
                }
                : {}),
            ...(parsed.camera ? { camera: parsed.camera } : {}),
            ...(parsed.image_path ? { image_path: parsed.image_path } : {}),
            __arc_tool_image__: parsed.__arc_tool_image__,
        });
    } catch {
        return raw;
    }
}
