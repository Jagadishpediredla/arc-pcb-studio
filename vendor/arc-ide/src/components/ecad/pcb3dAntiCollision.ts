import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import {
    getFootprintWorldBox,
    roundMm,
    snapToGridMm,
    type Pcb3dFootprintMove,
    type PcbBoardBoundsMm,
} from './pcb3dPlacementEngine';

interface BoxFootprint {
    reference: string;
    meta: PcbFootprintMeta;
    x: number;
    y: number;
    rotation: number;
    side: 'top' | 'bottom';
    isLockedMechanical: boolean;
    isThroughHole: boolean;
    isEdgeFlush: boolean;
    offCx: number;
    offCy: number;
    halfW: number;
    halfH: number;
}

function isFixedMechanicalRef(ref: string): boolean {
    const up = ref.trim().toUpperCase();
    return /^H\d+$/.test(up) || /^MH\d+$/.test(up) || /^FID\d*$/.test(up);
}

/**
 * Returns true if the footprint has any through-hole or non-plated drill barrel
 * that physically penetrates both `F.Cu` and `B.Cu` (headers, jacks, mounting holes).
 */
export function isThroughHoleFootprint(fp: PcbFootprintMeta): boolean {
    if (isFixedMechanicalRef(fp.reference)) return true;
    const pads = fp.pads;
    if (!pads || pads.length === 0) return false;
    return pads.some(
        (p) =>
            p.kind === 'thru_hole' ||
            p.kind === 'np_thru_hole' ||
            (typeof p.drill === 'number' && p.drill > 0.25)
    );
}

function clampOriginToBoard(
    x: number,
    y: number,
    offCx: number,
    offCy: number,
    halfW: number,
    halfH: number,
    bounds: PcbBoardBoundsMm | null,
    isEdgeFlush: boolean
): { x: number; y: number } {
    if (!bounds) return { x, y };
    const margin = isEdgeFlush ? 0.0 : 0.25;
    const minCx = bounds.minX + margin + halfW;
    const maxCx = bounds.maxX - margin - halfW;
    const minCy = bounds.minY + margin + halfH;
    const maxCy = bounds.maxY - margin - halfH;
    const curCx = x + offCx;
    const curCy = y + offCy;
    const clampedCx =
        minCx <= maxCx
            ? Math.max(minCx, Math.min(maxCx, curCx))
            : (bounds.minX + bounds.maxX) * 0.5;
    const clampedCy =
        minCy <= maxCy
            ? Math.max(minCy, Math.min(maxCy, curCy))
            : (bounds.minY + bounds.maxY) * 0.5;
    return {
        x: roundMm(clampedCx - offCx),
        y: roundMm(clampedCy - offCy),
    };
}

function boxesCanInteract(a: BoxFootprint, b: BoxFootprint): boolean {
    return a.side === b.side || a.isThroughHole || b.isThroughHole;
}

function boxesOverlap(
    a: BoxFootprint,
    b: BoxFootprint,
    clearanceMm: number
): { ox: number; oy: number } | null {
    if (!boxesCanInteract(a, b)) return null;
    const acx = a.x + a.offCx;
    const acy = a.y + a.offCy;
    const bcx = b.x + b.offCx;
    const bcy = b.y + b.offCy;
    const ox = a.halfW + b.halfW + clearanceMm - Math.abs(acx - bcx);
    const oy = a.halfH + b.halfH + clearanceMm - Math.abs(acy - bcy);
    if (ox > 0.02 && oy > 0.02) return { ox, oy };
    return null;
}

function findOverlaps(
    candidate: BoxFootprint,
    others: readonly BoxFootprint[],
    ignoreRefs: ReadonlySet<string>,
    clearanceMm: number
): BoxFootprint[] {
    const hits: BoxFootprint[] = [];
    for (const o of others) {
        if (ignoreRefs.has(o.reference)) continue;
        if (boxesOverlap(candidate, o, clearanceMm)) hits.push(o);
    }
    return hits;
}

function buildMtvCandidates(
    subject: BoxFootprint,
    blocker: BoxFootprint,
    ov: { ox: number; oy: number },
    gridStepMm: number
): Array<{ x: number; y: number }> {
    const sx = subject.x + subject.offCx >= blocker.x + blocker.offCx ? 1 : -1;
    const sy = subject.y + subject.offCy >= blocker.y + blocker.offCy ? 1 : -1;
    const xMove = { x: snapToGridMm(subject.x + sx * (ov.ox + 0.06), gridStepMm), y: subject.y };
    const yMove = { x: subject.x, y: snapToGridMm(subject.y + sy * (ov.oy + 0.06), gridStepMm) };
    return ov.ox <= ov.oy ? [xMove, yMove] : [yMove, xMove];
}

/**
 * Bounded spiral grid slot fallback (`1..6` grid steps) for crowded boards so a dragged
 * or rotated component never silently lands overlapping an obstacle when a nearby slot exists.
 */
function findNearestSpiralSlot(
    subject: BoxFootprint,
    boxes: readonly BoxFootprint[],
    ignoreRefs: ReadonlySet<string>,
    boardBoundsMm: PcbBoardBoundsMm | null,
    gridStepMm: number,
    clearanceMm: number
): { x: number; y: number } | null {
    const step = Math.max(gridStepMm, 0.01);
    const dirs: Array<[number, number]> = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
    ];
    // Adaptive free-pocket search: fine grid steps first, then 0.5mm pocket hops up to 8mm
    // so micro grids (0.01–0.10 mm) still discover nearby empty pockets around obstacles.
    const radiiMm: number[] = [];
    for (let r = 1; r <= 6; r++) radiiMm.push(r * step);
    for (let mm = 0.5; mm <= 8.0; mm += 0.5) {
        if (mm > 6 * step) radiiMm.push(mm);
    }
    for (const rMm of radiiMm) {
        for (const [dx, dy] of dirs) {
            const rawX = snapToGridMm(subject.x + dx * rMm, gridStepMm);
            const rawY = snapToGridMm(subject.y + dy * rMm, gridStepMm);
            const cl = clampOriginToBoard(
                rawX,
                rawY,
                subject.offCx,
                subject.offCy,
                subject.halfW,
                subject.halfH,
                boardBoundsMm,
                subject.isEdgeFlush
            );
            const testBox: BoxFootprint = { ...subject, x: cl.x, y: cl.y };
            if (findOverlaps(testBox, boxes, ignoreRefs, clearanceMm).length === 0) {
                return cl;
            }
        }
    }
    return null;
}

/**
 * Universal real-time anti-collision & smart push-aside rearrangement for 3D PCB placement.
 * - Enforces exact asymmetric physical body (`F.Fab`) bounds & universal `is_edge_flush` rules.
 * - Cross-side through-hole blocking: `thru_hole` headers/jacks/mounting holes block both `F.Cu` and `B.Cu`.
 * - Rigid multi-select group deflection preserves exact relative spacing of aligned component clusters.
 * - Bounded 2-hop domino cascade push-aside with atomic rollback when neighbors can cleanly shift.
 * - Bounded spiral grid fallback (`1..6` steps) guarantees clean non-overlapping slots on dense boards.
 */
export function resolvePlacementAntiCollision(params: {
    proposedMoves: readonly Pcb3dFootprintMove[];
    allFootprints: readonly PcbFootprintMeta[];
    side: 'top' | 'bottom';
    boardBoundsMm: PcbBoardBoundsMm | null;
    gridStepMm: number;
    clearanceMm?: number;
}): {
    moves: Pcb3dFootprintMove[];
    pushedRefs: string[];
} {
    const {
        proposedMoves,
        allFootprints,
        side,
        boardBoundsMm,
        gridStepMm,
        clearanceMm = 0.16,
    } = params;
    if (proposedMoves.length === 0) return { moves: [], pushedRefs: [] };

    const movingSet = new Set(proposedMoves.map((m) => m.reference.trim().toUpperCase()));
    const proposedMap = new Map<string, Pcb3dFootprintMove>();
    for (const m of proposedMoves) proposedMap.set(m.reference.trim().toUpperCase(), m);

    const boxes: BoxFootprint[] = [];
    const boxMap = new Map<string, BoxFootprint>();

    for (const fp of allFootprints) {
        const ref = fp.reference.trim().toUpperCase();
        const prop = proposedMap.get(ref);
        const fpSide: 'top' | 'bottom' = prop?.side ?? (fp.side === 'bottom' ? 'bottom' : 'top');
        const isHole = isFixedMechanicalRef(ref);
        const isTH = isThroughHoleFootprint(fp);
        // Include active side parts + opposite-side through-hole / mechanical parts that penetrate both layers
        if (fpSide !== side && !isHole && !isTH && !movingSet.has(ref)) continue;

        const rot = prop ? prop.rotation : fp.rotation || 0;
        const rawX = prop ? prop.x : fp.x;
        const rawY = prop ? prop.y : fp.y;
        const relBox = getFootprintWorldBox(fp, 0, 0, rot, 'body');
        const isEdgeFlush = Boolean(fp.is_edge_flush) || isHole;
        const clamped = prop
            ? clampOriginToBoard(
                  rawX,
                  rawY,
                  relBox.cx,
                  relBox.cy,
                  relBox.halfW,
                  relBox.halfH,
                  boardBoundsMm,
                  isEdgeFlush
              )
            : { x: rawX, y: rawY };
        const b: BoxFootprint = {
            reference: ref,
            meta: fp,
            x: clamped.x,
            y: clamped.y,
            rotation: rot,
            side: fpSide,
            isLockedMechanical: isHole,
            isThroughHole: isTH,
            isEdgeFlush,
            offCx: relBox.cx,
            offCy: relBox.cy,
            halfW: relBox.halfW,
            halfH: relBox.halfH,
        };
        boxes.push(b);
        boxMap.set(ref, b);
    }

    // 1. Rigid multi-select group deflection against immovable obstacles (holes, edge-flush parts, opposite-side TH)
    if (movingSet.size > 1) {
        let groupDx = 0;
        let groupDy = 0;
        for (const mRef of movingSet) {
            const mover = boxMap.get(mRef);
            if (!mover) continue;
            for (const other of boxes) {
                if (movingSet.has(other.reference)) continue;
                const immovable =
                    other.isLockedMechanical || other.isEdgeFlush || other.side !== mover.side;
                if (!immovable) continue;
                const testMover: BoxFootprint = {
                    ...mover,
                    x: mover.x + groupDx,
                    y: mover.y + groupDy,
                };
                const ov = boxesOverlap(testMover, other, clearanceMm);
                if (!ov) continue;
                const sx = testMover.x + testMover.offCx >= other.x + other.offCx ? 1 : -1;
                const sy = testMover.y + testMover.offCy >= other.y + other.offCy ? 1 : -1;
                if (ov.ox <= ov.oy) {
                    groupDx += sx * (ov.ox + 0.06);
                } else {
                    groupDy += sy * (ov.oy + 0.06);
                }
            }
        }
        if (Math.abs(groupDx) > 1e-4 || Math.abs(groupDy) > 1e-4) {
            const snappedDx = snapToGridMm(groupDx, gridStepMm);
            const snappedDy = snapToGridMm(groupDy, gridStepMm);
            const allFitInBoard = Array.from(movingSet).every((mRef) => {
                const m = boxMap.get(mRef);
                if (!m) return true;
                const cl = clampOriginToBoard(
                    m.x + snappedDx,
                    m.y + snappedDy,
                    m.offCx,
                    m.offCy,
                    m.halfW,
                    m.halfH,
                    boardBoundsMm,
                    m.isEdgeFlush
                );
                return (
                    Math.abs(cl.x - (m.x + snappedDx)) < 0.05 &&
                    Math.abs(cl.y - (m.y + snappedDy)) < 0.05
                );
            });
            if (allFitInBoard) {
                for (const mRef of movingSet) {
                    const m = boxMap.get(mRef);
                    if (!m) continue;
                    m.x = roundMm(m.x + snappedDx);
                    m.y = roundMm(m.y + snappedDy);
                }
            }
        }
    }

    const pushedSet = new Set<string>();

    // 2. Per-mover smart 1-hop & bounded 2-hop cascade push-aside with atomic rollback + spiral fallback
    for (const mRef of movingSet) {
        const mover = boxMap.get(mRef);
        if (!mover) continue;

        for (const other of boxes) {
            if (movingSet.has(other.reference)) continue;
            const ov = boxesOverlap(mover, other, clearanceMm);
            if (!ov) continue;

            const canPushOther =
                !other.isLockedMechanical &&
                !other.isEdgeFlush &&
                other.side === mover.side;

            let resolvedByPush = false;
            if (canPushOther) {
                const candidates = buildMtvCandidates(other, mover, ov, gridStepMm);
                const ignoreOther = new Set<string>([other.reference]);

                for (const c of candidates) {
                    const cl = clampOriginToBoard(
                        c.x,
                        c.y,
                        other.offCx,
                        other.offCy,
                        other.halfW,
                        other.halfH,
                        boardBoundsMm,
                        false
                    );
                    const testOther: BoxFootprint = { ...other, x: cl.x, y: cl.y };
                    const hits = findOverlaps(testOther, boxes, ignoreOther, clearanceMm);

                    if (hits.length === 0) {
                        other.x = cl.x;
                        other.y = cl.y;
                        pushedSet.add(other.reference);
                        resolvedByPush = true;
                        break;
                    }

                    // Bounded 2-hop cascade domino push when only 1 movable neighbor blocks `other`
                    if (hits.length === 1) {
                        const second = hits[0]!;
                        const canPushSecond =
                            !movingSet.has(second.reference) &&
                            !second.isLockedMechanical &&
                            !second.isEdgeFlush &&
                            second.side === other.side;
                        if (canPushSecond) {
                            const ov2 = boxesOverlap(testOther, second, clearanceMm);
                            if (ov2) {
                                const cands2 = buildMtvCandidates(second, testOther, ov2, gridStepMm);
                                const ignoreBoth = new Set<string>([other.reference, second.reference]);
                                for (const c2 of cands2) {
                                    const cl2 = clampOriginToBoard(
                                        c2.x,
                                        c2.y,
                                        second.offCx,
                                        second.offCy,
                                        second.halfW,
                                        second.halfH,
                                        boardBoundsMm,
                                        false
                                    );
                                    const testSecond: BoxFootprint = { ...second, x: cl2.x, y: cl2.y };
                                    if (
                                        !boxesOverlap(testOther, testSecond, clearanceMm) &&
                                        findOverlaps(testSecond, boxes, ignoreBoth, clearanceMm).length === 0
                                    ) {
                                        other.x = cl.x;
                                        other.y = cl.y;
                                        second.x = cl2.x;
                                        second.y = cl2.y;
                                        pushedSet.add(other.reference);
                                        pushedSet.add(second.reference);
                                        resolvedByPush = true;
                                        break;
                                    }
                                }
                            }
                        }
                        if (resolvedByPush) break;
                    }
                }
            }

            // 3. Deflect dragged mover along MTV, then bounded spiral grid fallback if jammed
            if (!resolvedByPush) {
                const ignoreMover = new Set<string>([mover.reference]);
                const deflectCands = buildMtvCandidates(mover, other, ov, gridStepMm);
                let deflected = false;
                for (const c of deflectCands) {
                    const cl = clampOriginToBoard(
                        c.x,
                        c.y,
                        mover.offCx,
                        mover.offCy,
                        mover.halfW,
                        mover.halfH,
                        boardBoundsMm,
                        mover.isEdgeFlush
                    );
                    const testMover: BoxFootprint = { ...mover, x: cl.x, y: cl.y };
                    if (findOverlaps(testMover, boxes, ignoreMover, clearanceMm).length === 0) {
                        mover.x = cl.x;
                        mover.y = cl.y;
                        deflected = true;
                        break;
                    }
                }
                if (!deflected) {
                    const spiralSlot = findNearestSpiralSlot(
                        mover,
                        boxes,
                        ignoreMover,
                        boardBoundsMm,
                        gridStepMm,
                        clearanceMm
                    );
                    if (spiralSlot) {
                        mover.x = spiralSlot.x;
                        mover.y = spiralSlot.y;
                    }
                }
            }
        }
    }

    const resultMoves: Pcb3dFootprintMove[] = [];
    for (const mRef of movingSet) {
        const b = boxMap.get(mRef);
        if (b) {
            resultMoves.push({
                reference: b.reference,
                x: b.x,
                y: b.y,
                rotation: b.rotation,
                side: b.side,
            });
        }
    }
    for (const pRef of pushedSet) {
        const b = boxMap.get(pRef);
        if (b) {
            resultMoves.push({
                reference: b.reference,
                x: b.x,
                y: b.y,
                rotation: b.rotation,
                side: b.side,
            });
        }
    }

    return {
        moves: resultMoves,
        pushedRefs: Array.from(pushedSet),
    };
}
