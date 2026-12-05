/**
 * schematicCompileHelper.ts — Unified Library Lookup, Smart Part Verification
 * (with fallback suggestions), and One-Shot Declarative Schematic Compiler Handler.
 * Keeps `handlers/ecadTools.ts` slim (<500-line modularity compliance).
 */

import { invoke } from '@tauri-apps/api/core';
import { isExplicitToolErrorText } from '../agents/core/ExecutionPolicyGuard';
import {
    recordHierarchicalSheetsPlanned,
    recordSchematicBlockBuilt,
    recordSchematicSheetCreated,
    recordSchematicSheetPlanned,
    recordSymbolVerified,
} from '../agents/specialists/pico/schematic/schematicStageGatekeeper';

type McpCaller = (toolName: string, args: Record<string, unknown>) => Promise<string>;
type PathResolver = (p?: string) => string | undefined;

const EXACT_ID_RE = /^[^:\s][^:]*:[^:\s][^:]*$/;

async function fetchSuggestionsForSymbol(libIdOrQuery: string, callKicadMcp: McpCaller) {
    const token = libIdOrQuery.includes(':') ? libIdOrQuery.split(':').pop() || libIdOrQuery : libIdOrQuery;
    try {
        const raw = await callKicadMcp('kicad_search_symbols', { query: token, max_results: 6, level: 'summary' });
        if (isExplicitToolErrorText(raw)) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
    } catch {
        return [];
    }
}

async function fetchSuggestionsForFootprint(fpOrQuery: string, callKicadMcp: McpCaller) {
    const token = fpOrQuery.includes(':') ? fpOrQuery.split(':').pop() || fpOrQuery : fpOrQuery;
    try {
        const raw = await callKicadMcp('kicad_search_footprints', { query: token, max_results: 6, level: 'standard' });
        if (isExplicitToolErrorText(raw)) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
    } catch {
        return [];
    }
}

async function lookupSingleSymbolOrQuery(
    item: Record<string, any>,
    callKicadMcp: McpCaller
): Promise<Record<string, any>> {
    const libId = typeof (item?.lib_id || item?.symbol_id) === 'string'
        ? String(item.lib_id || item.symbol_id).trim()
        : '';
    const query = typeof item?.query === 'string' ? item.query.trim() : '';
    const rawKind = String(item?.kind ?? item?.type ?? 'both').trim().toLowerCase();
    const kind = (
        rawKind === 'symbols' || rawKind === 'sym' ? 'symbol'
        : rawKind === 'footprints' || rawKind === 'fp' ? 'footprint'
        : rawKind === 'symbol' || rawKind === 'footprint' ? rawKind
        : 'both'
    ) as 'both' | 'symbol' | 'footprint';
    const maxResults = Math.min(20, Math.max(1, Number(item?.max_results ?? 8)));
    const includePins = item?.include_pins !== false;
    const detailLevel = item?.level === 'full' ? 'full' : 'standard';

    const compactSymbolObj = (rawDetail: any, isFull: boolean) => {
        if (!rawDetail || typeof rawDetail !== 'object') return rawDetail;
        if (isFull) return rawDetail;
        const rawPins = Array.isArray(rawDetail.pins) ? rawDetail.pins : [];
        const pins = rawPins.map((p: any) => ({
            number: p.number,
            name: p.name,
            electrical_type: p.electrical_type,
        }));
        const pins_compact = rawPins.map((p: any) => `${p.number}:${p.name}:${p.electrical_type}`);
        const props = rawDetail.properties && typeof rawDetail.properties === 'object'
            ? {
                ...(rawDetail.properties.Reference ? { Reference: rawDetail.properties.Reference } : {}),
                ...(rawDetail.properties.Value ? { Value: rawDetail.properties.Value } : {}),
                ...(rawDetail.properties.Footprint ? { Footprint: rawDetail.properties.Footprint } : {}),
            }
            : undefined;
        return {
            lib_id: rawDetail.lib_id,
            name: rawDetail.name,
            library: rawDetail.library,
            pin_count: rawDetail.pin_count ?? rawPins.length,
            ...(props && Object.keys(props).length > 0 ? { properties: props } : {}),
            pins_compact,
            pins,
        };
    };

    if (libId && EXACT_ID_RE.test(libId)) {
        if (kind === 'footprint') {
            const rawFp = await callKicadMcp('kicad_search_footprints', { query: libId, max_results: Math.max(maxResults, 10), level: detailLevel });
            if (isExplicitToolErrorText(rawFp)) {
                return { ok: false, footprint_id: libId, error: rawFp, footprints: [] };
            }
            const fpList = JSON.parse(rawFp);
            const exact = Array.isArray(fpList) ? fpList.find((c: any) => c?.footprint_id === libId) : null;
            if (exact) {
                return { ok: true, footprint_id: libId, exists: true, footprint: exact };
            }
            const suggestions = await fetchSuggestionsForFootprint(libId, callKicadMcp);
            return { ok: false, footprint_id: libId, exists: false, suggested_footprints: suggestions };
        }
        const rawSym = await callKicadMcp('kicad_get_symbol_info', { lib_id: libId, level: detailLevel });
        if (isExplicitToolErrorText(rawSym)) {
            const suggestions = await fetchSuggestionsForSymbol(libId, callKicadMcp);
            return { ok: false, lib_id: libId, error: rawSym, suggested_symbols: suggestions };
        }
        const { raw_lib_symbols_entries: _omit, ...detail } = JSON.parse(rawSym);
        const defaultFp = detail?.properties?.Footprint || '';
        const fpMatches = query
            ? await fetchSuggestionsForFootprint(query, callKicadMcp)
            : [];
        if (detail?.lib_id && Array.isArray(detail?.pins)) recordSymbolVerified();
        const isFull = item?.level === 'full';
        const symOut = compactSymbolObj(isFull ? JSON.parse(rawSym) : detail, isFull);
        return {
            ok: true,
            lib_id: symOut?.lib_id || libId,
            name: symOut?.name,
            pin_count: symOut?.pin_count,
            default_footprint: defaultFp || null,
            pins_compact: symOut?.pins_compact,
            ...(isFull ? { pins: symOut?.pins, symbol: symOut } : {}),
            ...(fpMatches.length > 0 ? { footprint_matches: fpMatches } : {}),
        };
    }

    const [symRaw, fpRaw] = await Promise.all([
        kind === 'footprint'
            ? Promise.resolve(null)
            : callKicadMcp('kicad_search_symbols', {
                query: query || libId,
                category: item?.category,
                max_results: maxResults,
                level: detailLevel === 'full' ? 'full' : 'summary',
            }),
        kind === 'symbol'
            ? Promise.resolve(null)
            : callKicadMcp('kicad_search_footprints', {
                query: query || libId,
                max_results: maxResults,
                level: detailLevel,
            }),
    ]);

    const errors = [symRaw, fpRaw].filter((raw): raw is string => Boolean(raw && isExplicitToolErrorText(raw)));
    const symbols = symRaw && !errors.includes(symRaw) ? JSON.parse(symRaw) : [];
    const footprints = fpRaw && !errors.includes(fpRaw) ? JSON.parse(fpRaw) : [];
    const topLibId = Array.isArray(symbols) && symbols[0]?.lib_id ? String(symbols[0].lib_id) : '';
    let topSymbolDetail: any = null;
    if (includePins && topLibId && kind !== 'footprint') {
        try {
            const dRaw = await callKicadMcp('kicad_get_symbol_info', { lib_id: topLibId, level: 'standard' });
            if (!isExplicitToolErrorText(dRaw)) {
                const { raw_lib_symbols_entries: _omit, ...rest } = JSON.parse(dRaw);
                if (rest?.lib_id && Array.isArray(rest?.pins)) recordSymbolVerified();
                topSymbolDetail = compactSymbolObj(rest, item?.level === 'full');
            } else {
                errors.push(dRaw);
            }
        } catch (error) {
            errors.push(String(error));
        }
    }

    return {
        ok: errors.length === 0,
        ...(errors.length > 0 ? { errors } : {}),
        query: query || libId,
        ...(topLibId ? { top_lib_id: topLibId } : {}),
        ...(topSymbolDetail?.pins_compact ? { pins_compact: topSymbolDetail.pins_compact } : {}),
        symbols: Array.isArray(symbols) ? symbols : [],
        ...(includePins && item?.level === 'full' ? { top_symbol_detail: topSymbolDetail } : {}),
        ...(kind !== 'symbol' ? { footprints: Array.isArray(footprints) ? footprints : [] } : {}),
    };
}

export async function handleLookupLibrary(
    args: Record<string, any>,
    callKicadMcp: McpCaller
): Promise<string> {
    const queries = Array.isArray(args?.queries) ? args.queries.slice(0, 16) : [];
    const libIds = Array.isArray(args?.lib_ids) ? args.lib_ids.slice(0, 24) : [];
    const verifyParts = Array.isArray(args?.verify) ? args.verify.slice(0, 32) : [];

    // Batched / multi-mode execution (parallelized in ONE tool call)
    if (queries.length > 0 || libIds.length > 0 || verifyParts.length > 0) {
        const defaultKind = args?.kind ?? args?.type ?? 'both';
        const defaultMax = args?.max_results ?? 6;
        const defaultIncludePins = args?.include_pins !== false;
        const verifiedLibIds = new Set(
            verifyParts
                .map((p: any) => (typeof p?.lib_id === 'string' ? p.lib_id.trim() : ''))
                .filter(Boolean)
        );
        const dedupedLibIds = libIds.filter((id: any) => !verifiedLibIds.has(String(id || '').trim()));

        const [queryResults, symbolDetails, verifyResult] = await Promise.all([
            queries.length > 0
                ? Promise.all(
                    queries.map((q: any) => {
                        const item = typeof q === 'string'
                            ? { query: q, kind: defaultKind, max_results: defaultMax, include_pins: defaultIncludePins }
                            : {
                                kind: defaultKind,
                                max_results: defaultMax,
                                include_pins: defaultIncludePins,
                                ...q,
                            };
                        return lookupSingleSymbolOrQuery({ level: args?.level, ...item }, callKicadMcp);
                    })
                )
                : Promise.resolve(undefined),
            dedupedLibIds.length > 0
                ? Promise.all(
                    dedupedLibIds.map((id: any) =>
                        lookupSingleSymbolOrQuery({ lib_id: String(id || ''), kind: defaultKind, level: args?.level }, callKicadMcp)
                    )
                )
                : Promise.resolve(undefined),
            verifyParts.length > 0
                ? handleVerifySchematicParts({ parts: verifyParts }, callKicadMcp).then((r) => {
                    try { return JSON.parse(r); } catch { return { ok: false, error: r }; }
                })
                : Promise.resolve(undefined),
        ]);

        const allOk =
            (queryResults ? queryResults.every((r) => r.ok !== false) : true) &&
            (symbolDetails ? symbolDetails.every((r) => r.ok !== false) : true) &&
            (verifyResult ? verifyResult.ok !== false : true);

        return JSON.stringify({
            ok: allOk,
            ...(queryResults ? { queries: queryResults } : {}),
            ...(symbolDetails ? { symbols: symbolDetails } : {}),
            ...(verifyResult ? { verification: verifyResult } : {}),
        });
    }

    const libId = typeof (args?.lib_id || args?.symbol_id) === 'string'
        ? String(args.lib_id || args.symbol_id).trim()
        : '';
    const query = typeof args?.query === 'string' ? args.query.trim() : '';

    if (!libId && !query) {
        return 'Error: ecad_lookup_library requires query, lib_id, queries[], lib_ids[], or verify[].';
    }

    const single = await lookupSingleSymbolOrQuery(args, callKicadMcp);
    return JSON.stringify(single);
}

export async function handleVerifySchematicParts(
    args: Record<string, any>,
    callKicadMcp: McpCaller
): Promise<string> {
    if (!Array.isArray(args?.parts) || args.parts.length < 1 || args.parts.length > 32) {
        return 'Error: supply 1–32 parts as [{lib_id, footprint?, pins?}].';
    }
    const symbols = new Map<string, Promise<any>>();
    const footprints = new Map<string, Promise<boolean>>();

    const results = await Promise.all(args.parts.map(async (part: any) => {
        const libId = typeof part?.lib_id === 'string' ? part.lib_id.trim() : '';
        const requestedFootprint = typeof part?.footprint === 'string' ? part.footprint.trim() : '';
        if (!EXACT_ID_RE.test(libId) || (requestedFootprint && !EXACT_ID_RE.test(requestedFootprint))) {
            const suggested_symbols = libId ? await fetchSuggestionsForSymbol(libId, callKicadMcp) : [];
            return {
                lib_id: libId,
                ok: false,
                error: 'Use exact Library:Name identifiers.',
                suggested_symbols,
            };
        }
        try {
            if (!symbols.has(libId)) {
                symbols.set(
                    libId,
                    callKicadMcp('kicad_get_symbol_info', { lib_id: libId }).then((raw) => {
                        if (isExplicitToolErrorText(raw)) throw new Error(raw);
                        const detail = JSON.parse(raw);
                        if (detail.lib_id !== libId || !Array.isArray(detail.pins)) {
                            throw new Error('KiCad returned no exact symbol match.');
                        }
                        return detail;
                    })
                );
            }
            const detail = await symbols.get(libId);
            const fp = requestedFootprint || detail.properties?.Footprint || '';
            if (fp && !footprints.has(fp)) {
                footprints.set(
                    fp,
                    callKicadMcp('kicad_search_footprints', { query: fp, max_results: 20 }).then((raw) => {
                        if (isExplicitToolErrorText(raw)) throw new Error(raw);
                        const candidates = JSON.parse(raw);
                        return Array.isArray(candidates) && candidates.some((c: any) => c?.footprint_id === fp);
                    })
                );
            }
            const footprintExists = fp ? await footprints.get(fp) : false;
            const suggestedFootprints = fp && !footprintExists ? await fetchSuggestionsForFootprint(fp, callKicadMcp) : [];
            const requestedPins = Array.isArray(part.pins) ? part.pins.map(String) : [];
            const pins = detail.pins.filter((pin: any) => !requestedPins.length || requestedPins.includes(pin.number));
            const missingPins = requestedPins.filter((num: string) => !pins.some((pin: any) => pin.number === num));
            const ok = Boolean(footprintExists) && !missingPins.length;
            if (ok) recordSymbolVerified();
            return {
                lib_id: libId,
                footprint: fp || null,
                ok,
                footprint_exists: Boolean(footprintExists),
                ...(suggestedFootprints.length ? { suggested_footprints: suggestedFootprints } : {}),
                package_matches_library_default: fp === detail.properties?.Footprint,
                pin_count: detail.pins.length,
                missing_pins: missingPins,
                pins: pins.slice(0, 24).map((pin: any) => [pin.number, pin.name, pin.electrical_type]),
                pins_truncated: pins.length > 24,
                pins_compact: pins.map((pin: any) => `${pin.number}:${pin.name}:${pin.electrical_type}`),
            };
        } catch (err) {
            const suggested_symbols = await fetchSuggestionsForSymbol(libId, callKicadMcp);
            return {
                lib_id: libId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
                ...(suggested_symbols.length ? { suggested_symbols } : {}),
            };
        }
    }));

    return JSON.stringify({
        ok: results.every((part) => part.ok),
        verified: results.filter((part) => part.ok).length,
        pin_fields: ['number', 'name', 'type'],
        parts: results,
    });
}

export async function handleApplySchematicPlan(
    args: Record<string, any>,
    deps: {
        resolveEcadPath: PathResolver;
        readSchematicBlockInventory: (file: string) => Promise<{ blocks: Array<{ id: string; title: string; kind: string }> }>;
        scheduleWorkspaceRefresh: (file: string, delayMs?: number) => void;
    }
): Promise<string> {
    const file = deps.resolveEcadPath(args?.file || args?.sch_path);
    const hasBlocks = Array.isArray(args?.blocks) && args.blocks.length > 0;
    const hasSheets = Array.isArray(args?.sheets) && args.sheets.length > 0;
    if (!file || (!hasBlocks && !hasSheets)) {
        return 'Error: file and at least one of blocks or sheets are required for ecad_apply_schematic_plan.';
    }

    try {
        let blocks = Array.isArray(args?.blocks) ? args.blocks : [];
        let existingFrames: Array<{ id: string; title: string; kind: string }> = [];
        try {
            const inventory = await deps.readSchematicBlockInventory(file);
            existingFrames = inventory.blocks.filter((b) => b.kind === 'section_block');
        } catch {
            // File does not exist yet — one-shot Rust compiler creates .kicad_sch/.kicad_pro + frames automatically
        }

        if (existingFrames.length > 0 && blocks.length > 0) {
            blocks = blocks.map((block: { block_id?: string; title?: string }) => {
                const requested = (block.block_id ?? block.title ?? '').trim().toLowerCase();
                if (!requested) return block;
                const matching = existingFrames.filter(
                    (f) => f.id.toLowerCase() === requested || f.title.toLowerCase() === requested
                );
                return matching.length === 1 ? { ...block, title: matching[0].title } : block;
            });
        }

        const receipts = await invoke<
            Array<{
                file: string;
                block_title: string;
                placed_refs: string[];
                wired_nets?: string[];
                no_connect_count?: number;
                label_collision_refs: string[];
                warnings?: string[];
            }>
        >('ecad_apply_schematic_plan', {
            file,
            paper: args?.paper ?? null,
            title: args?.title ?? null,
            blocks,
            sheets: Array.isArray(args?.sheets) ? args.sheets : null,
            compactFrames: args?.compact_frames !== false,
            checks: Array.isArray(args?.checks) ? args.checks : null,
        });

        recordSchematicSheetCreated(file);
        if (hasSheets) {
            recordHierarchicalSheetsPlanned(file, args.sheets);
        }
        recordSchematicSheetPlanned(
            file,
            receipts.map((r, i) => ({ id: `blk_${i + 1}`, title: r.block_title }))
        );
        for (const block of receipts) {
            recordSchematicBlockBuilt(file, block.block_title, block.label_collision_refs.length === 0);
        }

        if (typeof window !== 'undefined' && args?.open_in_editor !== false) {
            try {
                const { useEcadStore } = await import('../../stores/ecadStore');
                const store = useEcadStore.getState();
                const proPath = file.replace(/\.kicad_sch$/i, '.kicad_pro');
                if (!store.project || store.project.root_sch_path?.replace(/\\/g, '/') !== file.replace(/\\/g, '/')) {
                    await store.openProject(proPath, { preferredTab: 'schematic' });
                    window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } }));
                }
            } catch {}
        }
        deps.scheduleWorkspaceRefresh(file, 250);

        const result = {
            ok: true,
            file,
            blocks: receipts.map((block) => ({
                title: block.block_title,
                placed: block.placed_refs.length,
                nets: block.wired_nets?.length ?? 0,
                label_collisions: block.label_collision_refs,
                ...(block.warnings?.length ? { warnings: block.warnings } : {}),
            })),
        };

        if (args?.include_preview === true) {
            try {
                const { runEcadSnipView } = await import('./ecadVisualSnip');
                const snip = JSON.parse(await runEcadSnipView({ file, mode: 'sheet', max_width: 896 }, deps.resolveEcadPath));
                return JSON.stringify({
                    ...result,
                    __arc_tool_image__: snip.__arc_tool_image__,
                    preview_error: snip.error,
                });
            } catch (error) {
                return JSON.stringify({ ...result, preview_error: String(error) });
            }
        }
        return JSON.stringify(result);
    } catch (error) {
        return `Error: ${String(error)}`;
    }
}
