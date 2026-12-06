import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import type { Pcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    buildFlowRibbonsMesh,
    renderSelectedNetFlowOverlay,
} from './pcb3dFlowRibbonMesh';
import {
    buildCornerQuadGeometry,
    buildVectorColorRibbonsMesh,
    canPlaceBadge,
    computeContinuousSegmentOffsets,
    createEndpointRingMesh,
    createHotspotBadgeSprite,
    resolveLayerWorldY,
    sampleLayerFieldNorm,
} from './pcb3dPowerThermalHelpers';
import {
    ALL_POWER_RAILS_KEY,
    buildFieldDataTexture,
    type PowerThermalSimResult,
    type SimOverlayMode,
    type SimRailSummary,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';
import { renderSignalOverlay } from './pcb3dSignalOverlay';

export * from './pcb3dPowerThermalTypes';
export { createHotspotBadgeSprite, resolveLayerWorldY } from './pcb3dPowerThermalHelpers';

export class Pcb3dPowerThermalOverlay {
    public readonly group = new THREE.Group();
    private disposables: Array<{ dispose: () => void }> = [];
    private flowMaterials: THREE.ShaderMaterial[] = [];
    private animated = false;
    private startMs = 0;

    constructor() {
        this.group.name = '__arc_pcb3d_power_thermal_overlay__';
    }

    public update(params: {
        result: PowerThermalSimResult | null;
        mode: SimOverlayMode;
        selectedRailNet: string | null;
        signalFilter?: SimSignalRole;
        selectedSignalNet?: string | null;
        selectedNet?: string | null;
        copperIndex?: Pcb3dNetCopperIndex | null;
        stackupLayers?: readonly string[];
        footprints?: readonly PcbFootprintMeta[];
        boardToWorld: PcbBoardToWorldTransform | null;
        enabled: boolean;
    }): void {
        this.clearMeshes();
        const {
            result,
            mode,
            selectedRailNet,
            signalFilter = 'all',
            selectedSignalNet = null,
            selectedNet = null,
            copperIndex = null,
            stackupLayers = ['F.Cu', 'B.Cu'],
            footprints,
            boardToWorld,
            enabled,
        } = params;

        if (!boardToWorld) {
            this.group.visible = false;
            this.animated = false;
            return;
        }

        const boardThick = Math.max(Math.abs(boardToWorld.topY - boardToWorld.bottomY), 0.0005);
        const surfaceLift = Math.max(boardThick * 0.14, 0.00024);
        const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);

        // When sim panel is closed but a net is selected (e.g. clicked trace / Nets tab),
        // still animate the slow FROM -> TO comet along that net!
        if (!enabled) {
            if (selectedNet) {
                this.group.visible = true;
                this.animated = renderSelectedNetFlowOverlay({
                    group: this.group,
                    disposables: this.disposables,
                    flowMaterials: this.flowMaterials,
                    selectedNet,
                    copperIndex,
                    result,
                    stackupLayers: result?.stackupLayers ?? stackupLayers,
                    footprints,
                    boardToWorld,
                    surfaceLift,
                    absScale,
                });
                if (this.animated) {
                    this.startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                }
                return;
            }
            this.group.visible = false;
            this.animated = false;
            return;
        }

        if (!result) {
            this.group.visible = false;
            this.animated = false;
            return;
        }

        this.group.visible = true;

        if (mode === 'sig_buses' || mode === 'sig_impedance' || mode === 'sig_crosstalk') {
            this.animated = renderSignalOverlay({
                group: this.group,
                disposables: this.disposables,
                flowMaterials: this.flowMaterials,
                result,
                mode,
                signalFilter,
                selectedSignalNet,
                footprints,
                boardToWorld,
                surfaceLift,
                absScale,
            });
            if (this.animated) {
                this.startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            }
            return;
        }

        const powerRails = result.rails.filter((r) => !r.ground);
        const targetRails: SimRailSummary[] =
            selectedRailNet === ALL_POWER_RAILS_KEY
                ? powerRails.length > 0
                    ? powerRails
                    : result.rails.slice(0, 1)
                : (() => {
                      const single =
                          result.rails.find((r) => r.net === selectedRailNet) ||
                          powerRails[0] ||
                          result.rails[0] ||
                          null;
                      return single ? [single] : [];
                  })();

        if (mode === 'thermal' && result.thermal.grid) {
            const g = result.thermal.grid;
            const x1 = g.x0 + g.nx * g.cellMm;
            const y1 = g.y0 + g.ny * g.cellMm;
            const planes: Array<{ data: number[]; worldY: number }> = [
                { data: g.topNorm, worldY: boardToWorld.topY + surfaceLift },
                { data: g.bottomNorm, worldY: boardToWorld.bottomY - surfaceLift },
            ];
            for (const pl of planes) {
                const tex = buildFieldDataTexture(pl.data, g.nx, g.ny, 'thermal', 208);
                const geo = buildCornerQuadGeometry(g.x0, g.y0, x1, y1, pl.worldY, boardToWorld);
                const mat = new THREE.MeshBasicMaterial({
                    map: tex,
                    transparent: true,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                    polygonOffset: true,
                    polygonOffsetFactor: -2,
                    polygonOffsetUnits: -2,
                });
                const mesh = new THREE.Mesh(geo, mat);
                mesh.renderOrder = 32;
                mesh.raycast = () => {};
                this.group.add(mesh);
                this.disposables.push(tex, geo, mat);
            }
            const markers: Array<{ label: string; at: [number, number]; side: string; color: string }> = [];
            for (const p of result.thermal.parts.slice(0, 3)) {
                if (p.at) {
                    const color = p.status === 'over' || p.tjC >= 100 ? '#EF4444' : p.status === 'near' || p.tjC >= 75 ? '#F59E0B' : '#38BDF8';
                    markers.push({ label: `${p.refdes} ${p.tjC.toFixed(1)}°C`, at: p.at, side: p.side, color });
                }
            }
            const placedThermal: Array<[number, number]> = [];
            for (const mk of markers) {
                if (!canPlaceBadge(mk.at, placedThermal, 7.5)) continue;
                const w = boardMmToWorld(mk.at[0], mk.at[1], boardToWorld);
                const yBase = mk.side === 'bottom' ? boardToWorld.bottomY - surfaceLift * 3 : boardToWorld.topY + surfaceLift * 3;
                const badge = createHotspotBadgeSprite(mk.label, mk.color, Math.max(absScale * 2.5, 0.0026));
                if (badge) {
                    badge.sprite.position.set(w.worldX, yBase + (mk.side === 'bottom' ? -absScale * 2.4 : absScale * 2.4), w.worldZ);
                    this.group.add(badge.sprite);
                    this.disposables.push(badge.tex, badge.mat);
                }
            }
            return;
        }

        if ((mode === 'ir_drop' || mode === 'current_density') && targetRails.length > 0) {
            const pal = mode === 'ir_drop' ? 'ir_drop' : 'current_density';
            const placedPower: Array<[number, number]> = [];
            for (const rail of targetRails) {
                if (rail.flowSegments.length > 0 && !rail.ground) {
                    const offsets = computeContinuousSegmentOffsets(rail.flowSegments);
                    let maxDist = 1;
                    for (let i = 0; i < rail.flowSegments.length; i++) {
                        const s = rail.flowSegments[i]!;
                        const dEnd = (offsets[i] ?? 0) + Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
                        if (dEnd > maxDist) maxDist = dEnd;
                    }
                    const vecSegs = rail.flowSegments.map((s, i) => {
                        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
                        const d0 = offsets[i] ?? 0;
                        const d1 = d0 + len;
                        if (mode === 'ir_drop') {
                            const f1 = sampleLayerFieldNorm(rail.layerFields, s.layerName, s.x1, s.y1, 'drop');
                            const f2 = sampleLayerFieldNorm(rail.layerFields, s.layerName, s.x2, s.y2, 'drop');
                            const tStart = f1 ?? Math.min(1, d0 / maxDist);
                            const tEnd = f2 ?? Math.min(1, d1 / maxDist);
                            return { ...s, tStart, tEnd, widthBoost: 1.05 };
                        }
                        const j1 = sampleLayerFieldNorm(rail.layerFields, s.layerName, s.x1, s.y1, 'j');
                        const j2 = sampleLayerFieldNorm(rail.layerFields, s.layerName, s.x2, s.y2, 'j');
                        const tStart = j1 !== null ? Math.max(j1, s.currentNorm * 0.85) : s.currentNorm;
                        const tEnd = j2 !== null ? Math.max(j2, s.currentNorm * 0.85) : s.currentNorm;
                        return { ...s, tStart, tEnd, widthBoost: 0.9 + Math.max(tStart, tEnd) * 0.45 };
                    });
                    const ribbons = buildVectorColorRibbonsMesh({
                        segments: vecSegs,
                        palette: pal,
                        stackupLayers: result.stackupLayers,
                        b2w: boardToWorld,
                        surfaceLift,
                    });
                    if (ribbons) {
                        this.group.add(ribbons.mesh);
                        this.disposables.push(ribbons.mesh.geometry, ribbons.material);
                    }
                } else {
                    for (const lf of rail.layerFields) {
                        const buf = mode === 'ir_drop' ? lf.dropNorm : lf.jNorm;
                        const x1 = lf.x0 + lf.nx * lf.cellMm;
                        const y1 = lf.y0 + lf.ny * lf.cellMm;
                        const worldY = resolveLayerWorldY(lf.layerName, result.stackupLayers, boardToWorld, surfaceLift);
                        const tex = buildFieldDataTexture(buf, lf.nx, lf.ny, pal, 185);
                        const geo = buildCornerQuadGeometry(lf.x0, lf.y0, x1, y1, worldY, boardToWorld);
                        const mat = new THREE.MeshBasicMaterial({
                            map: tex,
                            transparent: true,
                            depthWrite: false,
                            side: THREE.DoubleSide,
                            polygonOffset: true,
                            polygonOffsetFactor: -2,
                            polygonOffsetUnits: -2,
                        });
                        const mesh = new THREE.Mesh(geo, mat);
                        mesh.renderOrder = 34;
                        mesh.raycast = () => {};
                        this.group.add(mesh);
                        this.disposables.push(tex, geo, mat);
                    }
                }

                if (mode === 'ir_drop') {
                    const rootSeg = rail.flowSegments[0];
                    if (rootSeg && canPlaceBadge([rootSeg.x1, rootSeg.y1], placedPower, 7.5)) {
                        const ring = createEndpointRingMesh(rootSeg.x1, rootSeg.y1, boardToWorld, surfaceLift, absScale, 0x10b981);
                        this.group.add(ring.mesh);
                        this.disposables.push(ring.geo, ring.mat);
                        const badge = createHotspotBadgeSprite(
                            rail.sourceRefs[0] ? `${rail.sourceRefs[0]} ${rail.voltage}V` : `${rail.net} SRC`,
                            '#10B981',
                            Math.max(absScale * 2.5, 0.0026)
                        );
                        if (badge) {
                            const w = boardMmToWorld(rootSeg.x1, rootSeg.y1, boardToWorld);
                            badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.4, w.worldZ);
                            this.group.add(badge.sprite);
                            this.disposables.push(badge.tex, badge.mat);
                        }
                    }
                    const dropLoads = rail.loads
                        .filter((ld) => ld.at && ld.dropMv !== null && ld.dropMv >= 0.5)
                        .sort((a, b) => (b.dropMv ?? 0) - (a.dropMv ?? 0))
                        .slice(0, targetRails.length > 1 ? 1 : 3);
                    for (const ld of dropLoads) {
                        if (!canPlaceBadge(ld.at!, placedPower, 7.5)) continue;
                        const mv = ld.dropMv ?? 0;
                        const badgeColor = mv >= 50 ? '#EF4444' : mv >= 15 ? '#F59E0B' : '#10B981';
                        const ring = createEndpointRingMesh(
                            ld.at![0],
                            ld.at![1],
                            boardToWorld,
                            surfaceLift,
                            absScale,
                            mv >= 50 ? 0xef4444 : 0xf59e0b
                        );
                        this.group.add(ring.mesh);
                        this.disposables.push(ring.geo, ring.mat);
                        const badge = createHotspotBadgeSprite(
                            `${ld.refdes} -${mv.toFixed(1)}mV`,
                            badgeColor,
                            Math.max(absScale * 2.5, 0.0026)
                        );
                        if (badge) {
                            const w = boardMmToWorld(ld.at![0], ld.at![1], boardToWorld);
                            badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                            this.group.add(badge.sprite);
                            this.disposables.push(badge.tex, badge.mat);
                        }
                    }
                } else {
                    const viaGeo = new THREE.CylinderGeometry(absScale * 0.42, absScale * 0.42, boardThick * 1.4, 14);
                    const viaNormalMat = new THREE.MeshBasicMaterial({ color: 0x06b6d4 });
                    const viaOverMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
                    this.disposables.push(viaGeo, viaNormalMat, viaOverMat);
                    for (let vi = 0; vi < Math.min(rail.topVias.length, 6); vi++) {
                        const via = rail.topVias[vi]!;
                        const w = boardMmToWorld(via.at[0], via.at[1], boardToWorld);
                        const mesh = new THREE.Mesh(viaGeo, via.overCapacity ? viaOverMat : viaNormalMat);
                        mesh.position.set(w.worldX, (boardToWorld.topY + boardToWorld.bottomY) * 0.5, w.worldZ);
                        mesh.renderOrder = 40;
                        mesh.raycast = () => {};
                        this.group.add(mesh);
                        if (vi < 2 && canPlaceBadge(via.at, placedPower, 7.5)) {
                            const badge = createHotspotBadgeSprite(
                                `VIA ${via.jAMm2.toFixed(1)} A/mm²`,
                                via.overCapacity ? '#F43F5E' : '#06B6D4',
                                Math.max(absScale * 2.5, 0.0026)
                            );
                            if (badge) {
                                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.3, w.worldZ);
                                this.group.add(badge.sprite);
                                this.disposables.push(badge.tex, badge.mat);
                            }
                        }
                    }
                }
            }
            return;
        }

        if (mode === 'flow' && targetRails.length > 0) {
            const combinedSegments = targetRails.flatMap((r) => r.flowSegments);
            if (combinedSegments.length > 0) {
                const flow = buildFlowRibbonsMesh(combinedSegments, result.stackupLayers, boardToWorld, surfaceLift);
                if (flow) {
                    this.group.add(flow.mesh);
                    this.flowMaterials.push(flow.material);
                    this.disposables.push(flow.mesh.geometry, flow.material);
                    this.animated = true;
                    this.startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                }
            }
            const placedFlow: Array<[number, number]> = [];
            for (const rail of targetRails.slice(0, 2)) {
                const rootSeg = rail.flowSegments[0];
                if (rootSeg && canPlaceBadge([rootSeg.x1, rootSeg.y1], placedFlow, 7.5)) {
                    const ring = createEndpointRingMesh(rootSeg.x1, rootSeg.y1, boardToWorld, surfaceLift, absScale, 0x10b981);
                    this.group.add(ring.mesh);
                    this.disposables.push(ring.geo, ring.mat);
                    const badge = createHotspotBadgeSprite(
                        rail.sourceRefs[0] ? `FROM ${rail.sourceRefs[0]}` : `SRC ${rail.net}`,
                        '#10B981',
                        Math.max(absScale * 2.5, 0.0026)
                    );
                    if (badge) {
                        const w = boardMmToWorld(rootSeg.x1, rootSeg.y1, boardToWorld);
                        badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.5, w.worldZ);
                        this.group.add(badge.sprite);
                        this.disposables.push(badge.tex, badge.mat);
                    }
                }
                const topLoads = rail.loads.filter((ld) => ld.at).slice(0, targetRails.length > 1 ? 2 : 3);
                for (const ld of topLoads) {
                    if (!canPlaceBadge(ld.at!, placedFlow, 7.5)) continue;
                    const ring = createEndpointRingMesh(ld.at![0], ld.at![1], boardToWorld, surfaceLift, absScale, 0x38bdf8);
                    this.group.add(ring.mesh);
                    this.disposables.push(ring.geo, ring.mat);
                    const badge = createHotspotBadgeSprite(
                        `TO ${ld.refdes}`,
                        '#38BDF8',
                        Math.max(absScale * 2.5, 0.0026)
                    );
                    if (badge) {
                        const w = boardMmToWorld(ld.at![0], ld.at![1], boardToWorld);
                        badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                        this.group.add(badge.sprite);
                        this.disposables.push(badge.tex, badge.mat);
                    }
                }
            }
        }
    }

    public tick(nowMs: number): boolean {
        if (!this.animated || this.flowMaterials.length === 0) {
            return false;
        }
        const elapsedSec = Math.max(0, (nowMs - this.startMs) * 0.001);
        for (const mat of this.flowMaterials) {
            mat.uniforms.uTime.value = elapsedSec;
        }
        return true;
    }

    public isAnimating(): boolean {
        return this.animated && this.flowMaterials.length > 0;
    }

    private clearMeshes(): void {
        while (this.group.children.length > 0) {
            this.group.remove(this.group.children[0]!);
        }
        for (const d of this.disposables) {
            try {
                d.dispose();
            } catch {}
        }
        this.disposables = [];
        this.flowMaterials = [];
        this.animated = false;
    }

    public dispose(): void {
        this.clearMeshes();
    }
}
