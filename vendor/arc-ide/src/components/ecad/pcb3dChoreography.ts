import * as THREE from 'three';
import type { PcbPlacementTimeline, PcbRoutingTimeline } from '../../stores/ecad/ecadChoreographyStore';

export interface PcbBoardToWorldTransform {
    scaleX: number;
    scaleZ: number;
    offsetX: number;
    offsetZ: number;
    topY: number;
    bottomY: number;
    substrateMidY: number;
}

export interface DynamicPartGroupEntry {
    group: THREE.Group;
    center: THREE.Vector3;
    side: 'top' | 'bottom';
}

interface ActiveTraceMesh {
    mesh: THREE.Mesh;
    headMesh: THREE.Mesh;
    fullLen: number;
    x1: number;
    z1: number;
    y: number;
    dx: number;
    dz: number;
    startFrac: number;
    endFrac: number;
    cumStart: number;
    cumEnd: number;
}

interface ActiveViaMesh {
    mesh: THREE.Mesh;
    targetY: number;
    triggerFrac: number;
    liftOffset: number;
}

const LAYER_COPPER_HEX: Record<string, number> = {
    'F.Cu': 0xef4444,
    'B.Cu': 0x3b82f6,
    'In1.Cu': 0xf59e0b,
    'In2.Cu': 0xa855f7,
    'In3.Cu': 0x06b6d4,
    'In4.Cu': 0xec4899,
    'In5.Cu': 0xf97316,
    'In6.Cu': 0xeab308,
};

function clamp01(v: number): number {
    return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
    const k = clamp01(t);
    return 1 - Math.pow(1 - k, 3);
}

function easeInOutCubic(t: number): number {
    const k = clamp01(t);
    return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

export class Pcb3dChoreographySession {
    private readonly routeGroup = new THREE.Group();
    private readonly unitSegGeo: THREE.BoxGeometry;
    private readonly unitViaGeo: THREE.CylinderGeometry;
    private readonly unitHeadGeo: THREE.SphereGeometry;
    private readonly materials = new Map<string, THREE.MeshStandardMaterial>();
    private readonly traceMeshes: ActiveTraceMesh[] = [];
    private readonly viaMeshes: ActiveViaMesh[] = [];
    private builtRoutingId = -1;
    private parentScene: THREE.Scene | null = null;

    constructor() {
        // Unit box anchored at X=0 extending to X=+1 so scaling X extrudes cleanly from pad start
        this.unitSegGeo = new THREE.BoxGeometry(1, 1, 1);
        this.unitSegGeo.translate(0.5, 0, 0);
        this.unitViaGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
        this.unitHeadGeo = new THREE.SphereGeometry(0.5, 10, 8);
        this.routeGroup.name = '__arcPcb3dChoreographyRoutes__';
    }

    public attachToScene(scene: THREE.Scene): void {
        if (this.parentScene !== scene) {
            if (this.parentScene) this.parentScene.remove(this.routeGroup);
            this.parentScene = scene;
            scene.add(this.routeGroup);
        }
    }

    private getLayerMaterial(layer: string, colorHex: number): THREE.MeshStandardMaterial {
        const key = `${layer}:${colorHex}`;
        let mat = this.materials.get(key);
        if (!mat) {
            mat = new THREE.MeshStandardMaterial({
                color: colorHex,
                emissive: colorHex,
                emissiveIntensity: 0.35,
                metalness: 0.72,
                roughness: 0.28,
            });
            this.materials.set(key, mat);
        }
        return mat;
    }

    public clearRoutingMeshes(): void {
        while (this.routeGroup.children.length > 0) {
            this.routeGroup.remove(this.routeGroup.children[0]!);
        }
        this.traceMeshes.length = 0;
        this.viaMeshes.length = 0;
        this.builtRoutingId = -1;
    }

    private buildRoutingMeshes(
        routing: PcbRoutingTimeline,
        boardToWorld: PcbBoardToWorldTransform
    ): void {
        this.clearRoutingMeshes();
        this.builtRoutingId = routing.id;

        const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
        const thickness = Math.max(0.08 * absScale, (boardToWorld.topY - boardToWorld.bottomY) * 0.08);
        const viaHeight = Math.max(boardToWorld.topY - boardToWorld.bottomY + thickness * 1.4, 0.6 * absScale);
        const headMat = this.getLayerMaterial('HEAD', 0xfef08a);
        const viaMat = this.getLayerMaterial('VIA', 0xfbbf24);

        const maxRenderChains = 120;
        const chains = routing.chains.slice(0, maxRenderChains);

        for (const chain of chains) {
            const colorHex = LAYER_COPPER_HEX[chain.layer] ?? 0x38bdf8;
            const mat = this.getLayerMaterial(chain.layer, colorHex);
            const isBottom = chain.layer === 'B.Cu';
            const isInner = chain.layer.startsWith('In');
            const yPos = isBottom
                ? boardToWorld.bottomY - thickness * 0.65
                : isInner
                  ? boardToWorld.substrateMidY
                  : boardToWorld.topY + thickness * 0.65;

            for (const seg of chain.segments) {
                const x1 = seg.x1 * boardToWorld.scaleX + boardToWorld.offsetX;
                const z1 = seg.y1 * boardToWorld.scaleZ + boardToWorld.offsetZ;
                const x2 = seg.x2 * boardToWorld.scaleX + boardToWorld.offsetX;
                const z2 = seg.y2 * boardToWorld.scaleZ + boardToWorld.offsetZ;
                const dx = x2 - x1;
                const dz = z2 - z1;
                const fullLen = Math.hypot(dx, dz);
                if (fullLen <= 1e-6) continue;

                const widthWorld = Math.max(seg.width * absScale * 1.15, 0.14 * absScale);
                const mesh = new THREE.Mesh(this.unitSegGeo, mat);
                mesh.position.set(x1, yPos, z1);
                mesh.rotation.y = -Math.atan2(dz, dx);
                mesh.scale.set(1e-5, thickness, widthWorld);
                mesh.visible = false;
                this.routeGroup.add(mesh);

                const headMesh = new THREE.Mesh(this.unitHeadGeo, headMat);
                const headDiam = widthWorld * 1.35;
                headMesh.scale.set(headDiam, headDiam, headDiam);
                headMesh.position.set(x1, yPos, z1);
                headMesh.visible = false;
                this.routeGroup.add(headMesh);

                this.traceMeshes.push({
                    mesh,
                    headMesh,
                    fullLen,
                    x1,
                    z1,
                    y: yPos,
                    dx,
                    dz,
                    startFrac: chain.startFrac,
                    endFrac: chain.endFrac,
                    cumStart: seg.cumStartFrac,
                    cumEnd: seg.cumEndFrac,
                });
            }
        }

        const liftOffset = Math.max(viaHeight * 1.6, 2.0 * absScale);
        for (const v of routing.vias.slice(0, 120)) {
            const vx = v.x * boardToWorld.scaleX + boardToWorld.offsetX;
            const vz = v.y * boardToWorld.scaleZ + boardToWorld.offsetZ;
            const viaDiam = Math.max(v.size * absScale * 1.05, 0.35 * absScale);
            const mesh = new THREE.Mesh(this.unitViaGeo, viaMat);
            mesh.position.set(vx, boardToWorld.substrateMidY + liftOffset, vz);
            mesh.scale.set(viaDiam, viaHeight, viaDiam);
            mesh.visible = false;
            this.routeGroup.add(mesh);

            this.viaMeshes.push({
                mesh,
                targetY: boardToWorld.substrateMidY,
                triggerFrac: v.triggerFrac,
                liftOffset,
            });
        }
    }

    public resetDynamicPartGroups(dynamicPartGroups: Map<string, DynamicPartGroupEntry>): void {
        for (const entry of dynamicPartGroups.values()) {
            entry.group.position.copy(entry.center);
            entry.group.rotation.set(0, 0, 0);
            entry.group.scale.set(1, 1, 1);
            entry.group.visible = true;
            entry.group.updateMatrix();
            entry.group.updateMatrixWorld(true);
        }
    }

    public tick(params: {
        nowMs: number;
        boardToWorld: PcbBoardToWorldTransform | null;
        boardRadius: number;
        dynamicPartGroups: Map<string, DynamicPartGroupEntry>;
        placement: PcbPlacementTimeline | null;
        routing: PcbRoutingTimeline | null;
    }): { active: boolean; placementDone: boolean; routingDone: boolean } {
        const { nowMs, boardToWorld, boardRadius, dynamicPartGroups, placement, routing } = params;
        let placementDone = false;
        let routingDone = false;
        let anyActive = false;

        // 1. Animate 3D component pick-and-place moves, rotations, swaps & side flips
        if (placement && placement.active && boardToWorld) {
            const rawT = clamp01((nowMs - placement.startedAtMs) / Math.max(1, placement.durationMs));
            const hopSpan = Math.max(Math.abs(boardToWorld.scaleX) * 2.2, boardRadius * 0.06, 0.0025);

            for (let i = 0; i < placement.moved.length; i++) {
                const m = placement.moved[i]!;
                const dyn = dynamicPartGroups.get(m.reference);
                if (!dyn) continue;

                const u = easeInOutCubic(clamp01((rawT - (i % 6) * 0.025) / 0.86));
                const rem = 1 - u;

                // At u = 0, part is at previous board coordinates; at u = 1, settled cleanly at dyn.center
                const startOffsetX = -m.dxMm * boardToWorld.scaleX;
                const startOffsetZ = -m.dyMm * boardToWorld.scaleZ;
                const ySign = dyn.side === 'bottom' ? -1 : 1;
                const zHop = Math.sin(u * Math.PI) * hopSpan * ySign;

                dyn.group.position.set(
                    dyn.center.x + startOffsetX * rem,
                    dyn.center.y + zHop,
                    dyn.center.z + startOffsetZ * rem
                );

                // Smooth delta Y-rotation + 180-degree X-flip when switching Top <-> Bottom side
                const rotRad = ((m.dRotDeg * Math.PI) / 180) * rem;
                const flipRad = m.flippedSide ? Math.PI * rem : 0;
                dyn.group.rotation.set(flipRad, -rotRad, 0);

                if (m.sizeChanged) {
                    const s = 0.25 + 0.75 * easeOutCubic(u);
                    dyn.group.scale.set(s, s, s);
                } else {
                    dyn.group.scale.set(1, 1, 1);
                }
                dyn.group.updateMatrix();
                dyn.group.updateMatrixWorld(true);
            }

            for (let i = 0; i < placement.added.length; i++) {
                const a = placement.added[i]!;
                const dyn = dynamicPartGroups.get(a.reference);
                if (!dyn) continue;
                const u = easeOutCubic(clamp01((rawT - (i % 6) * 0.03) / 0.8));
                const ySign = dyn.side === 'bottom' ? -1 : 1;
                const dropY = (1 - u) * hopSpan * 1.4 * ySign;
                const s = 0.15 + 0.85 * u;
                dyn.group.position.set(dyn.center.x, dyn.center.y + dropY, dyn.center.z);
                dyn.group.rotation.set(0, 0, 0);
                dyn.group.scale.set(s, s, s);
                dyn.group.updateMatrix();
                dyn.group.updateMatrixWorld(true);
            }

            if (rawT >= 1) {
                this.resetDynamicPartGroups(dynamicPartGroups);
                placementDone = true;
            } else {
                anyActive = true;
            }
        }

        // 2. Animate 3D copper traces & via drops
        if (routing && routing.active && boardToWorld) {
            if (this.builtRoutingId !== routing.id) {
                this.buildRoutingMeshes(routing, boardToWorld);
            }
            if (nowMs >= routing.startedAtMs) {
                const rawT = clamp01((nowMs - routing.startedAtMs) / Math.max(1, routing.durationMs));
                for (const tm of this.traceMeshes) {
                    const chainU = easeInOutCubic(
                        clamp01((rawT - tm.startFrac) / Math.max(0.08, tm.endFrac - tm.startFrac))
                    );
                    if (chainU <= tm.cumStart) {
                        tm.mesh.visible = false;
                        tm.headMesh.visible = false;
                        continue;
                    }
                    const segLocal = clamp01((chainU - tm.cumStart) / Math.max(1e-4, tm.cumEnd - tm.cumStart));
                    tm.mesh.visible = true;
                    tm.mesh.scale.x = Math.max(1e-5, tm.fullLen * segLocal);
                    if (segLocal > 0.01 && segLocal < 0.99 && chainU < 0.99) {
                        tm.headMesh.visible = true;
                        tm.headMesh.position.set(tm.x1 + tm.dx * segLocal, tm.y, tm.z1 + tm.dz * segLocal);
                    } else {
                        tm.headMesh.visible = false;
                    }
                }

                for (const vm of this.viaMeshes) {
                    if (rawT < vm.triggerFrac) {
                        vm.mesh.visible = false;
                        continue;
                    }
                    const viaU = easeOutCubic(clamp01((rawT - vm.triggerFrac) / 0.24));
                    vm.mesh.visible = true;
                    vm.mesh.position.y = vm.targetY + vm.liftOffset * (1 - viaU);
                }

                if (rawT >= 1) {
                    this.clearRoutingMeshes();
                    routingDone = true;
                } else {
                    anyActive = true;
                }
            } else {
                anyActive = true;
            }
        } else if (this.traceMeshes.length > 0 || this.viaMeshes.length > 0) {
            this.clearRoutingMeshes();
        }

        return { active: anyActive, placementDone, routingDone };
    }

    public dispose(): void {
        this.clearRoutingMeshes();
        if (this.parentScene) {
            this.parentScene.remove(this.routeGroup);
            this.parentScene = null;
        }
        this.unitSegGeo.dispose();
        this.unitViaGeo.dispose();
        this.unitHeadGeo.dispose();
        for (const mat of this.materials.values()) {
            mat.dispose();
        }
        this.materials.clear();
    }
}
