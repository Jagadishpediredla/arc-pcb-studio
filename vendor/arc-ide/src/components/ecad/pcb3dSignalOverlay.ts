import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    addFromToMarkers,
    buildSignalRibbonsMesh,
    roleRgb,
    type SignalRibbonEntry,
} from './pcb3dFlowRibbonMesh';
import {
    canPlaceBadge,
    computeContinuousSegmentOffsets,
    createHotspotBadgeSprite,
    findNearestFootprintRef,
    orientAndAccumulateSegments,
} from './pcb3dPowerThermalHelpers';
import {
    ALL_SIGNAL_NETS_KEY,
    sampleColormapRgb,
    type PowerThermalSimResult,
    type SimSignalNetSummary,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';

function sigMidpoint(s: SimSignalNetSummary): [number, number] | null {
    if (s.segments.length === 0) return null;
    const mid = s.segments[Math.floor(s.segments.length / 2)]!;
    return [(mid.x1 + mid.x2) * 0.5, (mid.y1 + mid.y2) * 0.5];
}

export function renderSignalOverlay(params: {
    group: THREE.Group;
    disposables: Array<{ dispose: () => void }>;
    flowMaterials: THREE.ShaderMaterial[];
    result: PowerThermalSimResult;
    mode: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';
    signalFilter: SimSignalRole;
    selectedSignalNet: string | null;
    footprints?: readonly PcbFootprintMeta[];
    boardToWorld: PcbBoardToWorldTransform;
    surfaceLift: number;
    absScale: number;
}): boolean {
    const {
        group,
        disposables,
        flowMaterials,
        result,
        mode,
        signalFilter,
        selectedSignalNet,
        footprints,
        boardToWorld,
        surfaceLift,
        absScale,
    } = params;

    const allSignals = result.signals ?? [];
    const activeSignals =
        signalFilter === 'all' ? allSignals : allSignals.filter((s) => s.role === signalFilter);
    if (activeSignals.length === 0) return false;

    const singleNet =
        selectedSignalNet && selectedSignalNet !== ALL_SIGNAL_NETS_KEY
            ? activeSignals.find((s) => s.net === selectedSignalNet)?.net ?? null
            : null;

    const ribbons: SignalRibbonEntry[] = [];
    const placedBadges: Array<[number, number]> = [];
    const badgeScale = Math.max(absScale * 2.5, 0.0026);
    let animated = false;

    if (mode === 'sig_buses') {
        for (const s of activeSignals) {
            if (singleNet && s.net !== singleNet) continue;
            const rgb = roleRgb(s.role);
            const pulse = singleNet ? 1.0 : 0.0;
            if (pulse > 0) animated = true;
            const alpha = singleNet ? 0.98 : 0.86;
            const fpDriver = footprints?.find(
                (f) => f.reference.toUpperCase() === (s.driverRefs[0] || '').toUpperCase()
            );
            const chained = orientAndAccumulateSegments(
                s.segments,
                fpDriver ? [fpDriver.x, fpDriver.y] : null
            );
            for (const seg of chained.segments) {
                ribbons.push({ ...seg, rgb, pulse, alpha });
            }
            if (singleNet && s.net === singleNet && chained.startPt && chained.endPt) {
                const fromRef =
                    findNearestFootprintRef(chained.startPt, s.refs, footprints) ||
                    s.driverRefs[0] ||
                    s.refs[0] ||
                    s.net;
                const targets = s.refs.filter((r) => r.toUpperCase() !== fromRef.toUpperCase());
                const toRef =
                    findNearestFootprintRef(chained.endPt, s.refs, footprints, fromRef) ||
                    targets[0] ||
                    'END';
                addFromToMarkers({
                    group,
                    disposables,
                    startPt: chained.startPt,
                    endPt: chained.endPt,
                    fromLabel: `FROM ${fromRef}`,
                    toLabel: `TO ${toRef}`,
                    boardToWorld,
                    surfaceLift,
                    absScale,
                    placedBadges,
                });
            }
        }
    } else if (mode === 'sig_impedance') {
        const zVals = activeSignals.map((s) => s.z0Ohm).filter((v): v is number => v !== null);
        const zMin = zVals.length > 0 ? Math.min(...zVals) : 40;
        const zMax = zVals.length > 0 ? Math.max(...zVals, zMin + 15) : 100;
        for (const s of activeSignals) {
            if (singleNet && s.net !== singleNet) continue;
            const t = typeof s.z0Ohm === 'number' ? (s.z0Ohm - zMin) / Math.max(zMax - zMin, 1) : 0.4;
            const [r, g, b] = sampleColormapRgb(t, 'current_density');
            const rgb: [number, number, number] = [r / 255, g / 255, b / 255];
            const alpha = singleNet ? 0.98 : 0.86;
            const pulse = singleNet ? 0.95 : 0.0;
            if (pulse > 0) animated = true;
            const offsets = computeContinuousSegmentOffsets(s.segments);
            for (let si = 0; si < s.segments.length; si++) {
                const seg = s.segments[si]!;
                const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
                ribbons.push({ ...seg, dStart: offsets[si] ?? 0, dEnd: (offsets[si] ?? 0) + len, rgb, pulse, alpha });
            }
        }
        const pairs = result.diffPairs ?? [];
        const focus = singleNet ? activeSignals.find((s) => s.net === singleNet) : null;
        if (focus && focus.z0Ohm !== null) {
            const pt = sigMidpoint(focus);
            if (pt && canPlaceBadge(pt, placedBadges, 7.5)) {
                const w = boardMmToWorld(pt[0], pt[1], boardToWorld);
                const badge = createHotspotBadgeSprite(`${focus.net} ${focus.z0Ohm.toFixed(0)}Ω`, '#38BDF8', badgeScale);
                if (badge) {
                    badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 1.6, w.worldZ);
                    group.add(badge.sprite);
                    disposables.push(badge.tex, badge.mat);
                }
            }
        } else if (pairs.length > 0) {
            for (const dp of pairs.slice(0, 2)) {
                const s = activeSignals.find((x) => x.net === dp.posNet) || activeSignals.find((x) => x.net === dp.negNet);
                const pt = s ? sigMidpoint(s) : null;
                if (!pt || !canPlaceBadge(pt, placedBadges, 8.0)) continue;
                const w = boardMmToWorld(pt[0], pt[1], boardToWorld);
                const badge = createHotspotBadgeSprite(
                    `${dp.baseName} Δ${dp.skewMm.toFixed(1)}mm`,
                    dp.skewMm > 1.5 ? '#F59E0B' : '#06B6D4',
                    badgeScale
                );
                if (badge) {
                    badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 1.6, w.worldZ);
                    group.add(badge.sprite);
                    disposables.push(badge.tex, badge.mat);
                }
            }
        }
    } else {
        const pairs = result.crosstalkPairs ?? [];
        const focusedPair = singleNet
            ? pairs.find((cp) => cp.netA === singleNet || cp.netB === singleNet) ?? null
            : null;
        const focusedNets = focusedPair ? new Set([focusedPair.netA, focusedPair.netB]) : null;
        const severityByNet = new Map<string, string>();
        for (const cp of pairs) {
            for (const net of [cp.netA, cp.netB]) {
                const prev = severityByNet.get(net);
                if (cp.severity === 'high' || !prev) severityByNet.set(net, cp.severity);
            }
        }
        for (const s of allSignals) {
            const sev = severityByNet.get(s.net);
            if (!sev) continue;
            if (focusedNets && !focusedNets.has(s.net)) continue;
            if (!focusedNets && singleNet && s.net !== singleNet) continue;
            const rgb: [number, number, number] =
                sev === 'high'
                    ? [0.98, 0.30, 0.30]
                    : sev === 'warn'
                      ? [0.98, 0.65, 0.08]
                      : [0.06, 0.80, 0.94];
            const alpha = focusedNets ? 0.98 : 0.88;
            const pulse = focusedNets ? 0.95 : 0.0;
            if (pulse > 0) animated = true;
            const offsets = computeContinuousSegmentOffsets(s.segments);
            for (let si = 0; si < s.segments.length; si++) {
                const seg = s.segments[si]!;
                const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
                ribbons.push({ ...seg, dStart: offsets[si] ?? 0, dEnd: (offsets[si] ?? 0) + len, rgb, pulse, alpha });
            }
        }
        const badgeTarget = focusedPair ?? pairs[0] ?? null;
        if (badgeTarget && canPlaceBadge(badgeTarget.at, placedBadges, 8.0)) {
            const w = boardMmToWorld(badgeTarget.at[0], badgeTarget.at[1], boardToWorld);
            const colHex =
                badgeTarget.severity === 'high'
                    ? '#EF4444'
                    : badgeTarget.severity === 'warn'
                      ? '#F59E0B'
                      : '#06B6D4';
            const badge = createHotspotBadgeSprite(
                `${badgeTarget.netA}↔${badgeTarget.netB}`,
                colHex,
                badgeScale
            );
            if (badge) {
                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 1.6, w.worldZ);
                group.add(badge.sprite);
                disposables.push(badge.tex, badge.mat);
            }
        }
    }

    const meshRes = buildSignalRibbonsMesh(ribbons, result.stackupLayers, boardToWorld, surfaceLift);
    if (meshRes) {
        group.add(meshRes.mesh);
        flowMaterials.push(meshRes.material);
        disposables.push(meshRes.mesh.geometry, meshRes.material);
    }

    return animated;
}
