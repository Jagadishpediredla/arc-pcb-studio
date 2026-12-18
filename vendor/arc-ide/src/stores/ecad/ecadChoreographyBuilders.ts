import type { EcadProjectInfo, SchematicSymbolMeta } from './ecadTypes';
import {
    chainAddedSegmentsIntoWaves,
    diffFootprintPoses,
    diffPcbCopper,
    parseSchWireKeys,
    toFootprintPoseSnapshots,
    type FootprintPoseSnapshot,
    type MovedFootprintDelta,
    type PcbCopperVia,
    type TraceChainWave,
} from './pcbSexpDiff';

export type ChoreographySpeed = 0.75 | 1 | 1.5 | 2;

export interface SchematicBlockRef {
    index: number;
    id: string;
    title: string;
    boundsMm: [number, number, number, number];
    color: string;
}

export interface SchematicWaveItem {
    blockIndex: number;
    id: string;
    title: string;
    color: string;
    boundsMm: [number, number, number, number];
    startFrac: number;
    endFrac: number;
    waveGroup: number;
}

export interface SchematicRevealTimeline {
    id: number;
    label: string;
    mode: 'full_sheet' | 'incremental';
    startedAtMs: number;
    durationMs: number;
    blockWaves: SchematicWaveItem[];
    changedRefs: Set<string>;
    changedWireKeys: Set<string>;
    prevSymbolPositions: Map<string, { x: number; y: number }>;
    focusBoundsMm: [number, number, number, number] | null;
    userCameraCancelled: boolean;
    active: boolean;
}

export interface PcbPlacementTimeline {
    id: number;
    label: string;
    startedAtMs: number;
    durationMs: number;
    moved: MovedFootprintDelta[];
    added: FootprintPoseSnapshot[];
    dynamicRefs: Set<string>;
    focusBoundsMm: [number, number, number, number] | null;
    userCameraCancelled: boolean;
    active: boolean;
}

export interface TimedViaReveal extends PcbCopperVia {
    triggerFrac: number;
}

export interface PcbRoutingTimeline {
    id: number;
    label: string;
    startedAtMs: number;
    durationMs: number;
    chains: TraceChainWave[];
    vias: TimedViaReveal[];
    layerSweep: string[];
    focusBoundsMm: [number, number, number, number] | null;
    userCameraCancelled: boolean;
    active: boolean;
}

export interface LayerShiftTimeline {
    id: number;
    label: string;
    layers: string[];
    startedAtMs: number;
    durationMs: number;
    active: boolean;
}

export interface PreMutationSnapshot {
    capturedAtMs: number;
    pcbPath: string | null;
    schPath: string | null;
    pcbFootprints: FootprintPoseSnapshot[];
    pcbText: string | null;
    schSymbols: SchematicSymbolMeta[];
    schText: string | null;
}

export interface PendingMutationIntent {
    scope: 'sch' | 'pcb' | 'both';
    action: string;
    label: string;
    affectedRefs: string[];
    layerSweep: string[];
    createdAtMs: number;
}

export function computeBoundsFromPoints(
    pts: Array<{ x: number; y: number; pad?: number }>
): [number, number, number, number] | null {
    if (pts.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
        const pad = p.pad ?? 2;
        minX = Math.min(minX, p.x - pad);
        minY = Math.min(minY, p.y - pad);
        maxX = Math.max(maxX, p.x + pad);
        maxY = Math.max(maxY, p.y + pad);
    }
    if (!Number.isFinite(minX)) return null;
    return [minX, minY, maxX, maxY];
}

/**
 * Assigns synchronized parallel phase metadata across all schematic blocks so every block
 * rearranges components -> routes signal wires -> settles power & grounds simultaneously.
 */
export function buildConcurrentBlockWaves(blocks: SchematicBlockRef[]): SchematicWaveItem[] {
    return blocks.map((blk, rank) => ({
        blockIndex: blk.index,
        id: blk.id,
        title: blk.title,
        color: blk.color,
        boundsMm: blk.boundsMm,
        startFrac: (rank % 3) * 0.025,
        endFrac: 1,
        waveGroup: 0,
    }));
}

export function buildSchematicRevealTimeline(params: {
    id: number;
    startMs: number;
    speed: number;
    project: EcadProjectInfo;
    snap: PreMutationSnapshot | null;
    intent: PendingMutationIntent | null;
    schText?: string | null;
    blocks: SchematicBlockRef[];
}): SchematicRevealTimeline | null {
    const { id, startMs, speed, project, snap, intent, schText, blocks } = params;
    const schChanged =
        intent?.scope === 'sch' ||
        intent?.scope === 'both' ||
        Boolean(snap?.schText && schText && snap.schText !== schText);
    if (!schChanged) return null;

    const prevRefMap = new Map<string, SchematicSymbolMeta>();
    const prevSymbolPositions = new Map<string, { x: number; y: number }>();
    for (const s of snap?.schSymbols || []) {
        const key = s.reference.toUpperCase();
        prevRefMap.set(key, s);
        prevSymbolPositions.set(key, { x: Number(s.x) || 0, y: Number(s.y) || 0 });
    }

    const curSymbols = project.sch_symbols || [];
    const changedRefs = new Set<string>(intent?.affectedRefs.map((r) => r.toUpperCase()) || []);
    const changedPts: Array<{ x: number; y: number; pad?: number }> = [];

    for (const s of curSymbols) {
        const key = s.reference.toUpperCase();
        const prev = prevRefMap.get(key);
        if (!prev || Math.hypot(s.x - prev.x, s.y - prev.y) > 0.1 || s.value !== prev.value) {
            changedRefs.add(key);
            changedPts.push({ x: s.x, y: s.y, pad: 12 });
        }
    }

    const prevWires = snap?.schText ? parseSchWireKeys(snap.schText) : new Set<string>();
    const curWires = schText ? parseSchWireKeys(schText) : new Set<string>();
    const changedWireKeys = new Set<string>();
    for (const wk of curWires) {
        if (!prevWires.has(wk)) changedWireKeys.add(wk);
    }

    const isFullSheet =
        !snap ||
        prevRefMap.size === 0 ||
        changedRefs.size >= Math.max(4, curSymbols.length * 0.45) ||
        intent?.action === 'kicad_json_compile' ||
        intent?.action === 'apply_schematic_plan';

    if (!isFullSheet && changedRefs.size === 0 && changedWireKeys.size === 0) {
        return null;
    }

    const blockWaves = buildConcurrentBlockWaves(blocks);
    const rawDuration = isFullSheet
        ? Math.min(3800, Math.max(2400, 2200 + Math.max(blocks.length, 2) * 180))
        : Math.min(2600, Math.max(1500, 1200 + changedRefs.size * 120));

    return {
        id,
        label: intent?.label || (isFullSheet ? 'Arranging schematic blocks' : 'Placing & wiring schematic'),
        mode: isFullSheet ? 'full_sheet' : 'incremental',
        startedAtMs: startMs,
        durationMs: Math.round(rawDuration / speed),
        blockWaves,
        changedRefs,
        changedWireKeys,
        prevSymbolPositions,
        focusBoundsMm: computeBoundsFromPoints(changedPts),
        userCameraCancelled: false,
        active: true,
    };
}

export function buildPcbChoreographyTimelines(params: {
    nextId: () => number;
    startMs: number;
    speed: number;
    project: EcadProjectInfo;
    snap: PreMutationSnapshot | null;
    intent: PendingMutationIntent | null;
    pcbText?: string | null;
}): { placement: PcbPlacementTimeline | null; routing: PcbRoutingTimeline | null } {
    const { nextId, startMs, speed, project, snap, intent, pcbText } = params;
    const afterFootprints = toFootprintPoseSnapshots(project.pcb_footprints);
    const beforeFootprints = snap?.pcbFootprints || [];
    let placement: PcbPlacementTimeline | null = null;

    if (beforeFootprints.length > 0 && afterFootprints.length > 0) {
        const { moved, added } = diffFootprintPoses(beforeFootprints, afterFootprints);
        if (moved.length > 0 || added.length > 0) {
            const dynamicRefs = new Set<string>([
                ...moved.map((m) => m.reference),
                ...added.map((a) => a.reference),
            ]);
            const focusPts = [
                ...moved.map((m) => ({ x: m.to.x, y: m.to.y, pad: Math.max(m.to.width, m.to.height) + 4 })),
                ...added.map((a) => ({ x: a.x, y: a.y, pad: Math.max(a.width, a.height) + 4 })),
            ];
            const rawDuration = Math.min(2400, Math.max(1250, 950 + dynamicRefs.size * 35));
            placement = {
                id: nextId(),
                label: intent?.label || `Arranging ${dynamicRefs.size} footprint${dynamicRefs.size === 1 ? '' : 's'}`,
                startedAtMs: startMs,
                durationMs: Math.round(rawDuration / speed),
                moved,
                added,
                dynamicRefs,
                focusBoundsMm: computeBoundsFromPoints(focusPts),
                userCameraCancelled: false,
                active: true,
            };
        }
    }

    let routing: PcbRoutingTimeline | null = null;
    const { addedSegments, addedVias } = diffPcbCopper(snap?.pcbText, pcbText);
    const hasLayerSweep = Boolean(intent?.layerSweep && intent.layerSweep.length > 0);
    if (addedSegments.length > 0 || addedVias.length > 0 || hasLayerSweep) {
        const chains = chainAddedSegmentsIntoWaves(addedSegments, 6);
        const vias: TimedViaReveal[] = addedVias.map((v, idx) => ({
            ...v,
            triggerFrac: addedVias.length <= 1 ? 0.5 : 0.25 + (idx / Math.max(1, addedVias.length - 1)) * 0.55,
        }));
        const routePts = [
            ...addedSegments.slice(0, 80).map((s) => ({ x: (s.x1 + s.x2) * 0.5, y: (s.y1 + s.y2) * 0.5, pad: 4 })),
            ...addedVias.slice(0, 40).map((v) => ({ x: v.x, y: v.y, pad: 3 })),
        ];
        const delayStart = placement ? Math.round(placement.durationMs * 0.42) : 0;
        const rawDuration = Math.min(3000, Math.max(1500, 1200 + chains.length * 70 + vias.length * 25));
        routing = {
            id: nextId(),
            label: intent?.label || (chains.length > 0 ? `Routing ${chains.length} trace chain${chains.length === 1 ? '' : 's'}` : 'Arranging copper layers'),
            startedAtMs: startMs + delayStart,
            durationMs: Math.round(rawDuration / speed),
            chains,
            vias,
            layerSweep: intent?.layerSweep || [],
            focusBoundsMm: computeBoundsFromPoints(routePts),
            userCameraCancelled: false,
            active: true,
        };
    }

    return { placement, routing };
}
