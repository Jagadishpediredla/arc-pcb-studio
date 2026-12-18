import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';

export type Pcb3dLockSide = 'free' | 'top' | 'bottom';
export type Pcb3dGridStepMm = number;

export const PCB3D_GRID_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
    { value: 0.01, label: '0.01 mm' },
    { value: 0.025, label: '0.025 mm' },
    { value: 0.05, label: '0.05 mm' },
    { value: 0.1, label: '0.10 mm' },
    { value: 0.25, label: '0.25 mm' },
    { value: 0.5, label: '0.50 mm' },
    { value: 1.27, label: '1.27 mm' },
    { value: 2.54, label: '2.54 mm' },
];

export type Pcb3dAlignmentMode =
    | 'left'
    | 'center_x'
    | 'right'
    | 'top'
    | 'center_y'
    | 'bottom'
    | 'distribute_x'
    | 'distribute_y'
    | 'match_rot';

export interface Pcb3dFootprintMove {
    reference: string;
    x: number;
    y: number;
    rotation: number;
    side?: 'top' | 'bottom';
}

export interface FootprintWorldBox {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    cx: number;
    cy: number;
    halfW: number;
    halfH: number;
}

export interface Pcb3dSmartGuide {
    axis: 'x' | 'y';
    coordMm: number;
    fromMm: number;
    toMm: number;
    label?: string;
}

export interface PcbBoardBoundsMm {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

export function roundMm(val: number): number {
    return Math.round(val * 10000) / 10000;
}

export function normalizeDeg(deg: number): number {
    const r = ((deg % 360) + 360) % 360;
    return Math.abs(r - 360) < 1e-4 ? 0 : Math.round(r * 100) / 100;
}

export function snapToGridMm(valMm: number, gridStepMm: number): number {
    if (!Number.isFinite(valMm) || gridStepMm <= 0) return valMm;
    return roundMm(Math.round(valMm / gridStepMm) * gridStepMm);
}

export function worldToBoardMm(
    worldX: number,
    worldZ: number,
    boardToWorld: PcbBoardToWorldTransform
): { xMm: number; yMm: number } {
    const sx = Math.abs(boardToWorld.scaleX) > 1e-7 ? boardToWorld.scaleX : 0.001;
    const sz = Math.abs(boardToWorld.scaleZ) > 1e-7 ? boardToWorld.scaleZ : 0.001;
    return {
        xMm: (worldX - boardToWorld.offsetX) / sx,
        yMm: (worldZ - boardToWorld.offsetZ) / sz,
    };
}

export function boardMmToWorld(
    xMm: number,
    yMm: number,
    boardToWorld: PcbBoardToWorldTransform
): { worldX: number; worldZ: number } {
    return {
        worldX: xMm * boardToWorld.scaleX + boardToWorld.offsetX,
        worldZ: yMm * boardToWorld.scaleZ + boardToWorld.offsetZ,
    };
}

export function getRotatedFootprintHalfExtents(fp: {
    width: number;
    height: number;
    rotation?: number;
    body_width?: number;
    body_height?: number;
    courtyard_width?: number;
    courtyard_height?: number;
}): { halfW: number; halfH: number } {
    const hasLocal = (fp.body_width && fp.body_width > 0.1) || (fp.courtyard_width && fp.courtyard_width > 0.1);
    const w = Math.max((fp.body_width && fp.body_width > 0.1 ? fp.body_width : fp.courtyard_width) || fp.width || 1.2, 0.6);
    const h = Math.max((fp.body_height && fp.body_height > 0.1 ? fp.body_height : fp.courtyard_height) || fp.height || 1.2, 0.6);
    if (!hasLocal) {
        return { halfW: w * 0.5, halfH: h * 0.5 };
    }
    const rad = (-(fp.rotation || 0) * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    return { halfW: (c * w + s * h) * 0.5, halfH: (s * w + c * h) * 0.5 };
}

/**
 * Exact world-space AABB of a footprint's physical body (`F.Fab`/`B.Fab`) or courtyard (`F.CrtYd`),
 * respecting asymmetric pin-1 / connector / RF-module local offsets and KiCad CCW rotation.
 */
export function getFootprintWorldBox(
    fp: Pick<
        PcbFootprintMeta,
        | 'width'
        | 'height'
        | 'courtyard_width'
        | 'courtyard_height'
        | 'courtyard_offset_x'
        | 'courtyard_offset_y'
        | 'body_width'
        | 'body_height'
        | 'body_offset_x'
        | 'body_offset_y'
    >,
    x: number,
    y: number,
    rotDeg: number,
    mode: 'body' | 'courtyard' = 'body'
): FootprintWorldBox {
    const useBody = mode === 'body' && fp.body_width && fp.body_width > 0.1 && fp.body_height && fp.body_height > 0.1;
    const useCrt = !useBody && fp.courtyard_width && fp.courtyard_width > 0.1 && fp.courtyard_height && fp.courtyard_height > 0.1;
    if (!useBody && !useCrt) {
        const hw = Math.max(fp.width || 1.2, 0.6) * 0.5;
        const hh = Math.max(fp.height || 1.2, 0.6) * 0.5;
        return { minX: x - hw, maxX: x + hw, minY: y - hh, maxY: y + hh, cx: x, cy: y, halfW: hw, halfH: hh };
    }
    const lw = useBody ? fp.body_width! : fp.courtyard_width!;
    const lh = useBody ? fp.body_height! : fp.courtyard_height!;
    const ox = (useBody ? fp.body_offset_x : fp.courtyard_offset_x) ?? 0;
    const oy = (useBody ? fp.body_offset_y : fp.courtyard_offset_y) ?? 0;
    const rad = (-rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = x + ox * cos - oy * sin;
    const cy = y + ox * sin + oy * cos;
    const halfW = (Math.abs(cos) * lw + Math.abs(sin) * lh) * 0.5;
    const halfH = (Math.abs(sin) * lw + Math.abs(cos) * lh) * 0.5;
    return {
        minX: cx - halfW,
        maxX: cx + halfW,
        minY: cy - halfH,
        maxY: cy + halfH,
        cx,
        cy,
        halfW,
        halfH,
    };
}

export interface MagneticEdgeFlushResult {
    snapped: boolean;
    edge: 'left' | 'right' | 'top' | 'bottom' | null;
    x: number;
    y: number;
    rotation: number;
    guide: Pcb3dSmartGuide | null;
}

/**
 * Magnetically snaps any edge-mating connector (USB-C, USB, HDMI, RJ45, jack, SD, SMA, horizontal header)
 * or RF/Wi-Fi/BLE/LoRa antenna module so its physical `F.Fab` body edge aligns dead-flush (`0.000mm`)
 * with the nearest board edge and its mating/antenna face automatically points outward.
 */
export function computeMagneticEdgeFlushSnap(
    fp: PcbFootprintMeta,
    x: number,
    y: number,
    rotDeg: number,
    boardBoundsMm: PcbBoardBoundsMm | null,
    thresholdMm = 2.4
): MagneticEdgeFlushResult {
    if (!boardBoundsMm || !fp.is_edge_flush) {
        return { snapped: false, edge: null, x, y, rotation: rotDeg, guide: null };
    }
    const curBox = getFootprintWorldBox(fp, x, y, rotDeg, 'body');
    const candidates: Array<{ edge: 'left' | 'right' | 'top' | 'bottom'; gap: number; edgeCw: number }> = [
        { edge: 'left', gap: Math.abs(curBox.minX - boardBoundsMm.minX), edgeCw: 180 },
        { edge: 'right', gap: Math.abs(boardBoundsMm.maxX - curBox.maxX), edgeCw: 0 },
        { edge: 'top', gap: Math.abs(curBox.minY - boardBoundsMm.minY), edgeCw: 270 },
        { edge: 'bottom', gap: Math.abs(boardBoundsMm.maxY - curBox.maxY), edgeCw: 90 },
    ];
    candidates.sort((a, b) => a.gap - b.gap);
    const best = candidates[0]!;
    if (best.gap > thresholdMm) {
        return { snapped: false, edge: null, x, y, rotation: rotDeg, guide: null };
    }

    let nextRot = normalizeDeg(rotDeg);
    if (typeof fp.mating_outward_local_deg === 'number' && Number.isFinite(fp.mating_outward_local_deg)) {
        const targetCw = ((best.edgeCw - fp.mating_outward_local_deg) % 360 + 360) % 360;
        nextRot = normalizeDeg(-targetCw);
    }

    const relBox = getFootprintWorldBox(fp, 0, 0, nextRot, 'body');
    let nx = x;
    let ny = y;
    let guide: Pcb3dSmartGuide;
    if (best.edge === 'left') {
        nx = roundMm(boardBoundsMm.minX - relBox.minX);
        guide = { axis: 'x', coordMm: boardBoundsMm.minX, fromMm: boardBoundsMm.minY, toMm: boardBoundsMm.maxY };
    } else if (best.edge === 'right') {
        nx = roundMm(boardBoundsMm.maxX - relBox.maxX);
        guide = { axis: 'x', coordMm: boardBoundsMm.maxX, fromMm: boardBoundsMm.minY, toMm: boardBoundsMm.maxY };
    } else if (best.edge === 'top') {
        ny = roundMm(boardBoundsMm.minY - relBox.minY);
        guide = { axis: 'y', coordMm: boardBoundsMm.minY, fromMm: boardBoundsMm.minX, toMm: boardBoundsMm.maxX };
    } else {
        ny = roundMm(boardBoundsMm.maxY - relBox.maxY);
        guide = { axis: 'y', coordMm: boardBoundsMm.maxY, fromMm: boardBoundsMm.minX, toMm: boardBoundsMm.maxX };
    }
    return { snapped: true, edge: best.edge, x: nx, y: ny, rotation: nextRot, guide };
}

export function computeSmartAlignmentGuides(params: {
    primaryRef: string;
    primaryX: number;
    primaryY: number;
    primaryWidth: number;
    primaryHeight: number;
    primaryRotation: number;
    movingRefs: ReadonlySet<string>;
    allFootprints: readonly PcbFootprintMeta[];
    side: 'top' | 'bottom';
}): Pcb3dSmartGuide[] {
    const { primaryRef, primaryX, primaryY, primaryWidth, primaryHeight, primaryRotation, movingRefs, allFootprints, side } = params;
    const guides: Pcb3dSmartGuide[] = [];
    const tolMm = 0.14;
    const primaryMeta = allFootprints.find((f) => f.reference.trim().toUpperCase() === primaryRef.trim().toUpperCase());
    const pBox = primaryMeta
        ? getFootprintWorldBox(primaryMeta, primaryX, primaryY, primaryRotation, 'body')
        : getFootprintWorldBox({ width: primaryWidth, height: primaryHeight }, primaryX, primaryY, primaryRotation, 'body');
    const pPointsX = [pBox.cx, pBox.minX, pBox.maxX];
    const pPointsY = [pBox.cy, pBox.minY, pBox.maxY];
    let bestXGuide: Pcb3dSmartGuide | null = null;
    let bestXDist = tolMm;
    let bestYGuide: Pcb3dSmartGuide | null = null;
    let bestYDist = tolMm;

    for (const other of allFootprints) {
        const oRef = other.reference.trim().toUpperCase();
        if (movingRefs.has(oRef)) continue;
        if ((other.side === 'bottom' ? 'bottom' : 'top') !== side) continue;
        const oBox = getFootprintWorldBox(other, other.x, other.y, other.rotation || 0, 'body');
        const oPointsX = [oBox.cx, oBox.minX, oBox.maxX];
        const oPointsY = [oBox.cy, oBox.minY, oBox.maxY];

        for (const px of pPointsX) {
            for (const ox of oPointsX) {
                const d = Math.abs(px - ox);
                if (d <= bestXDist) {
                    bestXDist = d;
                    bestXGuide = {
                        axis: 'x',
                        coordMm: ox,
                        fromMm: Math.min(pBox.minY, oBox.minY) - 1.5,
                        toMm: Math.max(pBox.maxY, oBox.maxY) + 1.5,
                    };
                }
            }
        }
        for (const py of pPointsY) {
            for (const oy of oPointsY) {
                const d = Math.abs(py - oy);
                if (d <= bestYDist) {
                    bestYDist = d;
                    bestYGuide = {
                        axis: 'y',
                        coordMm: oy,
                        fromMm: Math.min(pBox.minX, oBox.minX) - 1.5,
                        toMm: Math.max(pBox.maxX, oBox.maxX) + 1.5,
                    };
                }
            }
        }
    }
    if (bestXGuide) guides.push(bestXGuide);
    if (bestYGuide) guides.push(bestYGuide);
    return guides;
}

export function detectFootprintCollisions(
    footprints: readonly PcbFootprintMeta[],
    activeSide: 'top' | 'bottom',
    _boardBoundsMm?: PcbBoardBoundsMm | null
): Set<string> {
    const colliding = new Set<string>();
    const boxes = footprints.map((f) => {
        const side: 'top' | 'bottom' = f.side === 'bottom' ? 'bottom' : 'top';
        const hasTht = (f.pads || []).some(
            (p) => p.kind === 'thru_hole' || p.kind === 'np_thru_hole'
        );
        return {
            fp: f,
            side,
            hasTht,
            ref: f.reference.trim().toUpperCase(),
            box: getFootprintWorldBox(f, f.x, f.y, f.rotation || 0, 'body'),
        };
    });

    for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i]!;
        for (let j = i + 1; j < boxes.length; j++) {
            const b = boxes[j]!;
            const onActive = a.side === activeSide || b.side === activeSide;
            if (!onActive) continue;
            const sameSide = a.side === b.side;
            if (!sameSide && !a.hasTht && !b.hasTht) continue;
            const overlapX = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
            const overlapY = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY);
            if (overlapX > 0.12 && overlapY > 0.12) {
                colliding.add(a.ref);
                colliding.add(b.ref);
            }
        }
    }
    return colliding;
}

export function computeFigmaAlignmentMoves(
    selectedRefs: readonly string[],
    footprints: readonly PcbFootprintMeta[],
    mode: Pcb3dAlignmentMode,
    gridStepMm: number
): Pcb3dFootprintMove[] {
    if (selectedRefs.length < 2) return [];
    const fpMap = new Map<string, PcbFootprintMeta>();
    for (const fp of footprints) fpMap.set(fp.reference.trim().toUpperCase(), fp);

    const items = selectedRefs
        .map((r) => fpMap.get(r.trim().toUpperCase()))
        .filter((f): f is PcbFootprintMeta => Boolean(f))
        .map((fp) => {
            const box = getFootprintWorldBox(fp, fp.x, fp.y, fp.rotation || 0, 'body');
            return { fp, box, offCx: box.cx - fp.x, offCy: box.cy - fp.y };
        });
    if (items.length < 2) return [];

    const anchor = items[0]!;
    const minLeft = Math.min(...items.map((it) => it.box.minX));
    const maxRight = Math.max(...items.map((it) => it.box.maxX));
    const minTop = Math.min(...items.map((it) => it.box.minY));
    const maxBottom = Math.max(...items.map((it) => it.box.maxY));
    const avgX = items.reduce((acc, it) => acc + it.box.cx, 0) / items.length;
    const avgY = items.reduce((acc, it) => acc + it.box.cy, 0) / items.length;

    if (mode === 'distribute_x') {
        const sorted = [...items].sort((a, b) => a.box.cx - b.box.cx);
        const first = sorted[0]!;
        const last = sorted[sorted.length - 1]!;
        const innerWidths = sorted.slice(1, -1).reduce((acc, it) => acc + it.box.halfW * 2, 0);
        const clearSpan = last.box.minX - first.box.maxX - innerWidths;
        const gap = clearSpan / (sorted.length - 1);
        if (sorted.length >= 3 && gap >= 0.05) {
            let cursorX = first.box.maxX;
            return sorted.map((it, idx) => {
                if (idx === 0 || idx === sorted.length - 1) {
                    return { reference: it.fp.reference.trim().toUpperCase(), x: it.fp.x, y: it.fp.y, rotation: it.fp.rotation || 0 };
                }
                const targetCx = cursorX + gap + it.box.halfW;
                cursorX += gap + it.box.halfW * 2;
                return {
                    reference: it.fp.reference.trim().toUpperCase(),
                    x: snapToGridMm(targetCx - it.offCx, gridStepMm),
                    y: it.fp.y,
                    rotation: it.fp.rotation || 0,
                };
            });
        }
        const step = (last.box.cx - first.box.cx) / (sorted.length - 1);
        return sorted.map((it, idx) => ({
            reference: it.fp.reference.trim().toUpperCase(),
            x: idx === 0 || idx === sorted.length - 1 ? it.fp.x : snapToGridMm(first.box.cx + step * idx - it.offCx, gridStepMm),
            y: it.fp.y,
            rotation: it.fp.rotation || 0,
        }));
    }
    if (mode === 'distribute_y') {
        const sorted = [...items].sort((a, b) => a.box.cy - b.box.cy);
        const first = sorted[0]!;
        const last = sorted[sorted.length - 1]!;
        const innerHeights = sorted.slice(1, -1).reduce((acc, it) => acc + it.box.halfH * 2, 0);
        const clearSpan = last.box.minY - first.box.maxY - innerHeights;
        const gap = clearSpan / (sorted.length - 1);
        if (sorted.length >= 3 && gap >= 0.05) {
            let cursorY = first.box.maxY;
            return sorted.map((it, idx) => {
                if (idx === 0 || idx === sorted.length - 1) {
                    return { reference: it.fp.reference.trim().toUpperCase(), x: it.fp.x, y: it.fp.y, rotation: it.fp.rotation || 0 };
                }
                const targetCy = cursorY + gap + it.box.halfH;
                cursorY += gap + it.box.halfH * 2;
                return {
                    reference: it.fp.reference.trim().toUpperCase(),
                    x: it.fp.x,
                    y: snapToGridMm(targetCy - it.offCy, gridStepMm),
                    rotation: it.fp.rotation || 0,
                };
            });
        }
        const step = (last.box.cy - first.box.cy) / (sorted.length - 1);
        return sorted.map((it, idx) => ({
            reference: it.fp.reference.trim().toUpperCase(),
            x: it.fp.x,
            y: idx === 0 || idx === sorted.length - 1 ? it.fp.y : snapToGridMm(first.box.cy + step * idx - it.offCy, gridStepMm),
            rotation: it.fp.rotation || 0,
        }));
    }

    return items.map((it) => {
        let nextX = it.fp.x;
        let nextY = it.fp.y;
        let nextRot = it.fp.rotation || 0;
        if (mode === 'left') nextX = snapToGridMm(minLeft + it.box.halfW - it.offCx, gridStepMm);
        else if (mode === 'center_x') nextX = snapToGridMm(avgX - it.offCx, gridStepMm);
        else if (mode === 'right') nextX = snapToGridMm(maxRight - it.box.halfW - it.offCx, gridStepMm);
        else if (mode === 'top') nextY = snapToGridMm(minTop + it.box.halfH - it.offCy, gridStepMm);
        else if (mode === 'center_y') nextY = snapToGridMm(avgY - it.offCy, gridStepMm);
        else if (mode === 'bottom') nextY = snapToGridMm(maxBottom - it.box.halfH - it.offCy, gridStepMm);
        else if (mode === 'match_rot') nextRot = normalizeDeg(anchor.fp.rotation || 0);
        return { reference: it.fp.reference.trim().toUpperCase(), x: nextX, y: nextY, rotation: nextRot };
    });
}

export {
    applyFootprintPosesToKicadPcbText,
    stripRoutedCopperFromKicadPcbText,
} from './pcb3dSexpPatcher';
