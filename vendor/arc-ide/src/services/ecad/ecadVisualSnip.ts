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
    block?: string;
    ref?: string;
    part_ref?: string;
    net?: string;
    sheet_index?: number;
    sheet_name?: string;
    surroundings?: number;
    surroundings_mm?: number;
    bounds_mm?: [number, number, number, number];
    side?: 'top' | 'bottom' | 'all';
    layers?: string[];
    preset?: string;
    xray?: boolean;
    spotlight?: boolean;
    max_width?: number;
    format?: 'webp' | 'jpeg' | 'png';
    silent?: boolean;
    /** Capture up to 6 views/blocks/components/layers/3D angles in ONE call. */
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
        const { views: _omit, ...sharedDefaults } = args;
        const summaries: Array<Record<string, any>> = [];
        const images: any[] = [];
        for (const item of batch) {
            const merged: EcadSnipViewArgs = { ...sharedDefaults, ...item, views: undefined };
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

    const refTarget = (args.ref || args.part_ref || '').trim();
    const blockTarget = (args.block || '').trim();

    const inferredView: 'schematic' | 'pcb_2d' | 'pcb_3d' =
        args.view ||
        (args.mode === 'board' || args.pcb_path || args.preset || args.side || (args.layers && args.layers.length > 0)
            ? args.preset
                ? 'pcb_3d'
                : 'pcb_2d'
            : 'schematic');

    if (inferredView !== 'schematic' && useEcadStore.getState().project?.pcb_path) {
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
    const camera: Record<string, any> = { animate: false };
    if (resolvedBounds) {
        camera.bounds_mm = resolvedBounds;
        if (paperMm) camera.paper_mm = paperMm;
    } else if (inferredMode === 'sheet' || inferredMode === 'board') {
        camera.fit = true;
        if (normalizedPreset) camera.preset = normalizedPreset;
    } else if (refTarget) {
        camera.ref = refTarget;
        camera.surroundings = args.surroundings ?? 1.35;
        if (normalizedPreset) camera.preset = normalizedPreset;
    }

    // Crisp low-token image defaults (896px WebP/JPEG, zero DOM tree)
    const maxWidth = Math.max(480, Math.min(1280, Number(args.max_width) || (inferredMode === 'sheet' ? 1024 : 896)));
    const format = args.format || 'jpeg';

    const raw = await runSnipUi({
        target: 'circuit',
        file: targetFile,
        ecad_tab: inferredView,
        part_ref: !resolvedBounds && refTarget ? refTarget : undefined,
        net: args.net,
        sheet_index: sheetIndex,
        side: args.side,
        layers: args.layers,
        xray: args.xray,
        spotlight: args.spotlight,
        surroundings: args.surroundings ?? (inferredMode === 'component' ? 1.35 : undefined),
        camera,
        max_width: maxWidth,
        format,
        quality: 0.82,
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
            target: matchedLabel || blockTarget || refTarget || args.sheet_name || 'full_view',
            bounds_mm: resolvedBounds || null,
            available_blocks: availableBlocks && availableBlocks.length > 0 ? availableBlocks : undefined,
            size: parsed.size || null,
            __arc_tool_image__: parsed.__arc_tool_image__,
        });
    } catch {
        return raw;
    }
}
