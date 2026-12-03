/**
 * ecadAutoPcbSync.ts — Cached automatic Schematic <-> PCB parity check,
 * component sync, smart placement/rearrangement, and autoroute pipeline on PCB entry.
 */

import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';
import { readStorageString, writeStorageString } from '../storage/workspaceStorage';
import { arcToast } from '../../utils/toast';
import { buildBlankKiCad9Pcb, normSlash } from './ecadBlankTemplates';
import {
    type AutoLayoutLiveCallbacks,
    runWithAutoLayoutLiveListeners,
} from './ecadAutoLayoutListeners';
import type {
    EcadComponentSummary,
    EcadNetlistData,
    EcadProjectInfo,
} from '../../stores/ecad/ecadTypes';

const SYNC_CACHE_KEY = 'arc_ecad_pcb_sch_sync_v1';
const MAX_CACHE_ENTRIES = 64;

interface SyncCacheEntry {
    schSig: string;
    topologySig?: string;
    valueSig?: string;
    compCount: number;
    netCount: number;
    updatedAt: number;
    preservedImported?: boolean;
}

const memorySyncCache = new Map<string, SyncCacheEntry>();
const inFlightByProject = new Map<string, Promise<boolean>>();

function normPath(p: string | null | undefined): string {
    return normSlash(String(p || '').trim()).toLowerCase();
}

function readSyncCacheMap(): Record<string, SyncCacheEntry> {
    try {
        const raw = readStorageString(SYNC_CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, SyncCacheEntry>) : {};
    } catch {
        return {};
    }
}

function writeSyncCacheEntry(pcbPath: string, entry: SyncCacheEntry): void {
    const key = normPath(pcbPath);
    if (!key) return;
    memorySyncCache.set(key, entry);
    try {
        const map = readSyncCacheMap();
        map[key] = entry;
        const entries = Object.entries(map).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
        const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES));
        writeStorageString(SYNC_CACHE_KEY, JSON.stringify(trimmed));
    } catch {
        // Ignore storage quota errors cleanly
    }
}

function getSyncCacheEntry(pcbPath: string | null | undefined): SyncCacheEntry | null {
    const key = normPath(pcbPath);
    if (!key) return null;
    const mem = memorySyncCache.get(key);
    if (mem) return mem;
    const disk = readSyncCacheMap()[key];
    if (disk) {
        memorySyncCache.set(key, disk);
        return disk;
    }
    return null;
}

export function invalidatePcbSyncCache(pcbPath: string | null | undefined): void {
    const key = normPath(pcbPath);
    if (!key) return;
    memorySyncCache.delete(key);
    try {
        const map = readSyncCacheMap();
        if (key in map) {
            delete map[key];
            writeStorageString(SYNC_CACHE_KEY, JSON.stringify(map));
        }
    } catch {
        // ignore
    }
}

function fnv1a64Hex(input: string): string {
    let h1 = 0x811c9dc5 >>> 0;
    let h2 = 0xcbf29ce4 >>> 0;
    for (let i = 0; i < input.length; i++) {
        const c = input.charCodeAt(i);
        h1 ^= c;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= c ^ (i & 0xff);
        h2 = Math.imul(h2, 0x01000193) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function shortFpName(fp: string | null | undefined): string {
    const clean = String(fp || '').trim();
    if (!clean) return '';
    const idx = clean.lastIndexOf(':');
    return (idx >= 0 ? clean.slice(idx + 1) : clean).trim();
}

function isBoardOnlyOrMechanicalRef(ref: string | null | undefined): boolean {
    const r = String(ref || '').trim();
    if (!r) return true;
    return /^(H\d+|MH\d*|FID\d*|LOGO\w*|G\*+|REF\*+|MP\d*|MECH\w*|SHIELD\w*|TP_?MECH\w*|#.*)$/i.test(r);
}


export function formatAutoPcbSyncError(raw: string): string {
    const text = String(raw || '').trim();
    if (!text) return 'Unknown PCB sync error';
    const marker = 'PCB sync incomplete; source board unchanged:';
    const idx = text.indexOf(marker);
    if (idx >= 0) {
        const jsonPart = text.slice(idx + marker.length).trim();
        try {
            const parsed = JSON.parse(jsonPart);
            const missingFps: Array<{ ref?: string; footprint?: string; reason?: string }> = Array.isArray(parsed?.missing_footprints)
                ? parsed.missing_footprints
                : [];
            const missingPads: string[] = Array.isArray(parsed?.missing_pads) ? parsed.missing_pads : [];
            const parts: string[] = [];
            if (missingFps.length > 0) {
                const sample = missingFps
                    .slice(0, 4)
                    .map((m) => (m.footprint ? `${m.ref || '?'} (${m.footprint})` : `${m.ref || '?'}`))
                    .join(', ');
                const extra = missingFps.length > 4 ? ` +${missingFps.length - 4} more` : '';
                parts.push(`${missingFps.length} unresolved footprint(s): ${sample}${extra}`);
            }
            if (missingPads.length > 0) {
                parts.push(`${missingPads.length} unbound pad(s)`);
            }
            if (parts.length > 0) {
                return `PCB sync incomplete: ${parts.join('; ')}. Check project footprint libraries (fp-lib-table) or Footprint assignments.`;
            }
        } catch {
            // fall through to truncation
        }
    }
    return text.length > 260 ? `${text.slice(0, 257)}...` : text;
}

export function computeSchematicSyncSignature(netlist: EcadNetlistData | null | undefined): {
    schSig: string;
    topologySig: string;
    valueSig: string;
    nonPowerComps: EcadComponentSummary[];
    nonEmptyNetsCount: number;
} {
    const nonPowerComps = (netlist?.components || []).filter((c) => {
        const ref = String(c?.reference || '').trim();
        return Boolean(ref) && !ref.startsWith('#');
    });

    const topoCompParts = nonPowerComps
        .map((c) => {
            const ref = c.reference.trim();
            const fp = shortFpName(c.footprint);
            const pins = (c.pins || [])
                .map((p) => `${String(p.pin_num || '').trim()}:${String(p.net_name || '').trim()}`)
                .sort()
                .join(',');
            return `${ref}|${fp}|${pins}`;
        })
        .sort();

    const valueParts = nonPowerComps
        .map((c) => `${c.reference.trim()}=${String(c.value || '').trim()}`)
        .sort();

    const validNets = (netlist?.nets || []).filter((n) => {
        const name = String(n?.name || '').trim();
        return Boolean(name) && !name.startsWith('unconnected-');
    });

    const netParts = validNets
        .map((n) => {
            const nodes = (n.nodes || [])
                .map((nd) => `${String(nd.ref_des || '').trim()}.${String(nd.pin || '').trim()}`)
                .sort()
                .join(',');
            return `${n.name.trim()}|${nodes}`;
        })
        .sort();

    const topoPayload = `${topoCompParts.join(';')}\n${netParts.join(';')}`;
    const valPayload = valueParts.join(';');
    const topologySig = fnv1a64Hex(topoPayload);
    const valueSig = fnv1a64Hex(valPayload);
    const schSig = fnv1a64Hex(`${topologySig}|${valueSig}`);
    return {
        schSig,
        topologySig,
        valueSig,
        nonPowerComps,
        nonEmptyNetsCount: validNets.length,
    };
}

export function markPcbSchematicSynced(
    pcbPath: string | null | undefined,
    netlist: EcadNetlistData | null | undefined
): void {
    if (!pcbPath || !netlist) return;
    const { schSig, topologySig, valueSig, nonPowerComps, nonEmptyNetsCount } = computeSchematicSyncSignature(netlist);
    writeSyncCacheEntry(pcbPath, {
        schSig,
        topologySig,
        valueSig,
        compCount: nonPowerComps.length,
        netCount: nonEmptyNetsCount,
        updatedAt: Date.now(),
    });
}

export function seedBaselinePcbSyncCacheIfMissing(
    pcbPath: string | null | undefined,
    netlist: EcadNetlistData | null | undefined,
    preservedImported = false
): void {
    if (!pcbPath || !netlist) return;
    if (getSyncCacheEntry(pcbPath)) return;
    const { schSig, topologySig, valueSig, nonPowerComps, nonEmptyNetsCount } = computeSchematicSyncSignature(netlist);
    writeSyncCacheEntry(pcbPath, {
        schSig,
        topologySig,
        valueSig,
        compCount: nonPowerComps.length,
        netCount: nonEmptyNetsCount,
        updatedAt: Date.now(),
        preservedImported,
    });
}

function findRootSexprChildren(src: string): Array<{ start: number; end: number; tag: string; secondToken: string }> {
    const len = src.length;
    const firstOpen = src.indexOf('(');
    if (firstOpen < 0) return [];
    let i = firstOpen + 1;
    // Skip root tag ("kicad_pcb")
    while (i < len && /\s/.test(src[i])) i++;
    while (i < len && !/[\s()]/.test(src[i])) i++;

    const children: Array<{ start: number; end: number; tag: string; secondToken: string }> = [];
    let inString = false;
    let escape = false;

    while (i < len) {
        const ch = src[i];
        if (inString) {
            if (escape) {
                escape = false;
            } else if (ch === '\\') {
                escape = true;
            } else if (ch === '"') {
                inString = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inString = true;
            i++;
            continue;
        }
        if (ch === ')') break;
        if (ch === '(') {
            const start = i;
            let depth = 1;
            i++;
            let str = false;
            let esc = false;
            while (i < len && depth > 0) {
                const c = src[i];
                if (str) {
                    if (esc) esc = false;
                    else if (c === '\\') esc = true;
                    else if (c === '"') str = false;
                } else if (c === '"') {
                    str = true;
                } else if (c === '(') {
                    depth++;
                } else if (c === ')') {
                    depth--;
                }
                i++;
            }
            const slice = src.slice(start, i);
            const hdrMatch = slice.match(/^\(\s*([^\s()]+)(?:\s+(?:"([^"]*)"|([^\s()]+)))?/);
            children.push({
                start,
                end: i,
                tag: hdrMatch?.[1] || '',
                secondToken: hdrMatch?.[2] ?? hdrMatch?.[3] ?? '',
            });
            continue;
        }
        i++;
    }
    return children;
}

function extractFootprintRef(block: string): string {
    const prop = block.match(/\(\s*property\s+"Reference"\s+"([^"]+)"/);
    if (prop) return prop[1].trim();
    const fpText = block.match(/\(\s*fp_text\s+reference\s+(?:"([^"]+)"|([^\s()]+))/);
    return (fpText?.[1] || fpText?.[2] || '').trim();
}


function escapeSexprQuoted(val: string): string {
    return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Ultra-fast (<5ms) value-only delta patcher: when only component values changed
 * (same refs, same footprints, same net connectivity), updates `(property "Value" ...)`
 * directly in the `.kicad_pcb` S-expression without spawning Python or wiping traces.
 */
async function patchPcbComponentValuesInPlace(
    pcbPath: string,
    schComps: EcadComponentSummary[]
): Promise<boolean> {
    const raw = await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '');
    if (!raw || !raw.includes('(kicad_pcb')) return false;

    const valByRef = new Map<string, string>();
    for (const c of schComps) {
        const ref = String(c.reference || '').trim();
        const val = String(c.value || '').trim();
        if (ref && val) valByRef.set(ref, val);
    }

    const children = findRootSexprChildren(raw);
    if (children.length === 0) return false;

    let out = '';
    let cursor = 0;
    let mutated = false;

    for (const child of children) {
        if (child.tag !== 'footprint') continue;
        const block = raw.slice(child.start, child.end);
        const ref = extractFootprintRef(block);
        const nextVal = ref ? valByRef.get(ref) : undefined;
        if (!nextVal) continue;

        const escaped = escapeSexprQuoted(nextVal);
        let updatedBlock = block;
        const propRe = /(\(\s*property\s+"Value"\s+)"([^"\\]*(?:\\.[^"\\]*)*)"/;
        const legacyRe = /(\(\s*fp_text\s+value\s+)"([^"\\]*(?:\\.[^"\\]*)*)"/;
        if (propRe.test(updatedBlock)) {
            updatedBlock = updatedBlock.replace(propRe, (_m, prefix, cur) =>
                cur === escaped ? _m : `${prefix}"${escaped}"`
            );
        } else if (legacyRe.test(updatedBlock)) {
            updatedBlock = updatedBlock.replace(legacyRe, (_m, prefix, cur) =>
                cur === escaped ? _m : `${prefix}"${escaped}"`
            );
        }

        if (updatedBlock !== block) {
            out += raw.slice(cursor, child.start) + updatedBlock;
            cursor = child.end;
            mutated = true;
        }
    }

    if (!mutated) return false;
    out += raw.slice(cursor);
    await tauriInvoke('write_file', { path: pcbPath, content: out });
    return true;
}

export interface AutoPcbSyncContext {
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    setNetlist: (nl: EcadNetlistData) => void;
    setRendering: (rendering: boolean) => void;
    setBackgroundSyncing?: (syncing: boolean) => void;
    liveCallbacks?: AutoLayoutLiveCallbacks;
    clearDirtyPlacement?: () => void;
    onAfterSyncAndRoute?: () => void;
    setError: (error: string | null) => void;
    refreshProject: (force?: boolean, changedFiles?: string[]) => Promise<void>;
    isStillActiveProject?: (projectRoot: string) => boolean;
}

export async function syncAndRoutePcbOnEntryIfNeeded(ctx: AutoPcbSyncContext): Promise<boolean> {
    const project = ctx.project;
    if (!isTauriRuntime() || !project?.root_sch_path) return false;

    const projectKey = normPath(project.project_root);
    const existing = inFlightByProject.get(projectKey);
    if (existing) return existing;

    const run = (async (): Promise<boolean> => {
        try {
            const freshNetlist = await tauriInvoke<EcadNetlistData>('ecad_get_components_and_nets', {
                projectRoot: project.project_root,
                rootSchPath: project.root_sch_path,
            }).catch(() => ctx.netlist);

            if (!freshNetlist) return false;
            if (ctx.isStillActiveProject && !ctx.isStillActiveProject(project.project_root)) return false;
            ctx.setNetlist(freshNetlist);

            const { schSig, topologySig, valueSig, nonPowerComps, nonEmptyNetsCount } =
                computeSchematicSyncSignature(freshNetlist);
            const schStem =
                project.root_sch_path
                    ?.replace(/\\/g, '/')
                    .split('/')
                    .pop()
                    ?.replace(/\.kicad_sch$/i, '') ||
                project.name ||
                'board';
            const targetPcbPath = project.pcb_path || `${normSlash(project.project_root)}/${schStem}.kicad_pcb`;

            // First-time entry when no .kicad_pcb exists yet: let the user trigger Auto Layout & Route
            // explicitly from the 3D tab empty state card rather than silently creating a board in background.
            if (!project.pcb_path) {
                return false;
            }

            // 1. Blank schematic: ensure an empty .kicad_pcb exists cleanly without running autorouter
            if (nonPowerComps.length === 0) {
                if (!project.pcb_path) {
                    const blank = buildBlankKiCad9Pcb(project.name || schStem, 80, 60);
                    await tauriInvoke('write_file', { path: targetPcbPath, content: blank });
                    writeSyncCacheEntry(targetPcbPath, {
                        schSig,
                        topologySig,
                        valueSig,
                        compCount: 0,
                        netCount: 0,
                        updatedAt: Date.now(),
                    });
                    await ctx.refreshProject(true, [targetPcbPath]);
                    return true;
                }
                return false;
            }

            // 2. Compare schematic parts against PCB footprints & cached sync signature
            const pcbFps = project.pcb_footprints || [];
            const schRefSet = new Set(nonPowerComps.map((c) => c.reference.trim()));
            const pcbRefSet = new Set(pcbFps.map((f) => String(f.reference || '').trim()).filter(Boolean));

            const hasMissing = nonPowerComps.some(
                (c) => Boolean(String(c.footprint || "").trim()) && !pcbRefSet.has(c.reference.trim())
            );
            const hasExtra = pcbFps.some((f) => {
                const ref = String(f.reference || '').trim();
                return Boolean(ref) && !isBoardOnlyOrMechanicalRef(ref) && !schRefSet.has(ref);
            });
            const cached = getSyncCacheEntry(targetPcbPath);
            const hasPopulatedExistingBoard = Boolean(project.pcb_path && pcbFps.length > 0);

            let needsSync = false;
            if (!hasPopulatedExistingBoard) {
                needsSync = true;
            } else if (!cached) {
                // First encounter with an already-populated .kicad_pcb (e.g., imported KiCad project):
                // ALWAYS preserve pre-routed / user-authored boards untouched even when board-only
                // mounting holes, fiducials, logos, or DNP parts cause ref-count differences!
                let hasExistingBoardWork = false;
                if (project.pcb_path) {
                    const rawPcb = await tauriInvoke<string>('read_file', { path: project.pcb_path }).catch(() => '');
                    hasExistingBoardWork =
                        rawPcb.includes('(segment ') ||
                        rawPcb.includes('(via ') ||
                        rawPcb.includes('(arc ') ||
                        rawPcb.includes('(filled_polygon ') ||
                        rawPcb.includes('(zone ');
                }
                if (hasExistingBoardWork || (!hasMissing && !hasExtra)) {
                    writeSyncCacheEntry(targetPcbPath, {
                        schSig,
                        topologySig,
                        valueSig,
                        compCount: nonPowerComps.length,
                        netCount: nonEmptyNetsCount,
                        updatedAt: Date.now(),
                        preservedImported: hasExistingBoardWork,
                    });
                    return false;
                }
                needsSync = true;
            } else if (cached.preservedImported) {
                // Pre-routed imported board: stay completely untouched across PCB/3D tab switches
                // unless the schematic itself was actually edited since we cached it.
                needsSync = cached.schSig !== schSig;
            } else if (cached.schSig !== schSig || hasMissing || hasExtra) {
                needsSync = true;
            }

            if (!needsSync) return false;

            // Fast Path A (<5ms): value-only edit (same refs, footprints, and net connectivity).
            // Patch `(property "Value" ...)` directly in `.kicad_pcb` with ZERO Python, ZERO re-route!
            if (
                hasPopulatedExistingBoard &&
                project.pcb_path &&
                cached?.topologySig &&
                cached.topologySig === topologySig &&
                cached.valueSig !== valueSig &&
                !hasMissing &&
                !hasExtra
            ) {
                const patched = await patchPcbComponentValuesInPlace(project.pcb_path, nonPowerComps);
                writeSyncCacheEntry(project.pcb_path, {
                    schSig,
                    topologySig,
                    valueSig,
                    compCount: nonPowerComps.length,
                    netCount: nonEmptyNetsCount,
                    updatedAt: Date.now(),
                    preservedImported: cached.preservedImported,
                });
                if (patched) {
                    await ctx.refreshProject(false, [project.pcb_path]);
                }
                return true;
            }

            // Fast Path B: incremental structural update on an already-synced board preserves
            // existing board dimensions, untouched footprint positions, and existing copper routes,
            // updating only added/removed/changed components and routing only dirty nets live in 3D.
            const syncOnly = !hasPopulatedExistingBoard;
            const useIncremental = Boolean(hasPopulatedExistingBoard);
            const trackLive = !syncOnly && Boolean(ctx.liveCallbacks);

            if (!hasPopulatedExistingBoard || trackLive) {
                ctx.setRendering(true);
            } else {
                ctx.setBackgroundSyncing?.(true);
            }
            ctx.setError(null);

            const rawSide = readStorageString('arc_pcb_placement_side_mode', 'top_only');
            const sideMode = rawSide === 'double_sided' ? 'double_sided' : 'top_only';
            const rawDensity = readStorageString('arc_pcb_placement_density_mode', 'balanced');
            const densityMode =
                rawDensity === 'compact' || rawDensity === 'relaxed' ? rawDensity : 'balanced';
            const rawLayers = readStorageString('arc_pcb_copper_layers_mode', '2');
            const copperLayersMode =
                rawLayers === '2' || rawLayers === '4' || rawLayers === '6' || rawLayers === 'auto'
                    ? rawLayers
                    : '2';

            const invokeCreate = () =>
                tauriInvoke<string>('ecad_create_pcb_from_schematic', {
                    projectRoot: project.project_root,
                    rootSchPath: project.root_sch_path,
                    pcbPath: project.pcb_path || targetPcbPath,
                    incremental: useIncremental,
                    syncOnly,
                    sideMode,
                    densityMode,
                    copperLayersMode,
                });

            let resultPcbPath: string;
            let finalizeLive: (() => void) | null = null;
            let liveStartedAtMs = Date.now();
            if (trackLive && ctx.liveCallbacks) {
                const liveRes = await runWithAutoLayoutLiveListeners(
                    {
                        trackStages: true,
                        initialLabel: useIncremental ? 'Applying Schematic Delta' : 'Syncing Schematic & Footprints',
                        callbacks: ctx.liveCallbacks,
                    },
                    invokeCreate
                );
                resultPcbPath = liveRes.result;
                liveStartedAtMs = liveRes.startedAtMs;
                finalizeLive = liveRes.finalizeTimings;
            } else {
                resultPcbPath = await invokeCreate();
            }

            if (ctx.isStillActiveProject && !ctx.isStillActiveProject(project.project_root)) {
                ctx.liveCallbacks?.setProgress(null);
                ctx.liveCallbacks?.updateSnapshot(() => null);
                ctx.setBackgroundSyncing?.(false);
                ctx.setRendering(false);
                return false;
            }

            writeSyncCacheEntry(resultPcbPath || targetPcbPath, {
                schSig,
                topologySig,
                valueSig,
                compCount: nonPowerComps.length,
                netCount: nonEmptyNetsCount,
                updatedAt: Date.now(),
            });

            if (trackLive && ctx.liveCallbacks) {
                ctx.liveCallbacks.setProgress({
                    stage: 8,
                    totalStages: 8,
                    label: 'Rendering 3D & 2D Views',
                    startedAtMs: liveStartedAtMs,
                });
            }

            await ctx.refreshProject(true, [resultPcbPath || targetPcbPath]);
            ctx.clearDirtyPlacement?.();
            finalizeLive?.();
            ctx.setBackgroundSyncing?.(false);
            ctx.setRendering(false);
            if (!syncOnly) ctx.onAfterSyncAndRoute?.();
            return true;
        } catch (err: any) {
            const msg = formatAutoPcbSyncError(err?.message || String(err));
            const existingPopulated = Boolean(project.pcb_path && (project.pcb_footprints?.length || 0) > 0);
            if (!existingPopulated) {
                invalidatePcbSyncCache(project.pcb_path);
                ctx.setError(msg);
                arcToast.error(`Auto PCB sync failed: ${msg}`);
            } else {
                // Keep the existing PCB renderable in 2D and 3D instead of blocking both views
                arcToast.warning(`Showing existing PCB (${msg})`);
            }
            ctx.liveCallbacks?.setProgress(null);
            ctx.liveCallbacks?.updateSnapshot(() => null);
            ctx.setBackgroundSyncing?.(false);
            ctx.setRendering(false);
            return false;
        }
    })().finally(() => {
        inFlightByProject.delete(projectKey);
    });

    inFlightByProject.set(projectKey, run);
    return run;
}


const bgSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleBackgroundPcbUpdateFromSchematic(
    ctx: AutoPcbSyncContext,
    delayMs = 500
): void {
    const project = ctx.project;
    if (!isTauriRuntime() || !project?.root_sch_path || !project?.pcb_path) return;
    if ((project.pcb_footprints?.length ?? 0) === 0) return;
    const key = normPath(project.project_root);
    const existingTimer = bgSyncTimers.get(key);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
        bgSyncTimers.delete(key);
        if (ctx.isStillActiveProject && !ctx.isStillActiveProject(project.project_root)) return;
        void syncAndRoutePcbOnEntryIfNeeded(ctx);
    }, delayMs);
    bgSyncTimers.set(key, timer);
}
