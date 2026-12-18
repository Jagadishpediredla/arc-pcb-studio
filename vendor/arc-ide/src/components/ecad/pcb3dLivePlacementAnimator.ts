import * as THREE from 'three';
import type { EcadLiveBuildSnapshot, PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { DynamicPartGroupEntry, PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld, type Pcb3dFootprintMove } from './pcb3dPlacementEngine';
import {
    applyLiveFootprintPosesTo3dScene,
    disposeThreeGroupChildren,
    type InitialAndCurrentPose,
} from './pcb3dPlacementOverlays';

interface Pose3D { x: number; y: number; z: number; rx: number; ry: number; }

interface TweenCandidate {
    refKey: string;
    object: THREE.Object3D;
    from: Pose3D;
    to: Pose3D;
    isBottom: boolean;
    w: number;
    l: number;
    area: number;
    dist: number;
}

interface PartMotionTween {
    object: THREE.Object3D;
    from: Pose3D;
    to: Pose3D;
    ctrlX: number;
    ctrlZ: number;
    liftY: number;
    isBottom: boolean;
    startMs: number;
    durationMs: number;
    footprintW: number;
    footprintL: number;
    surfaceY: number;
    targetGhost: THREE.LineLoop | null;
}

interface SeatPulseRing {
    mesh: THREE.LineLoop;
    mat: THREE.LineBasicMaterial;
    startMs: number;
    durationMs: number;
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function wrapAngleDelta(fromRad: number, toRad: number): number {
    let d = (toRad - fromRad) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
}

function createRectLoop(w: number, l: number, color: number, opacity: number) {
    const hw = Math.max(w * 0.5, 0.0005);
    const hl = Math.max(l * 0.5, 0.0005);
    const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-hw, 0, -hl),
        new THREE.Vector3(hw, 0, -hl),
        new THREE.Vector3(hw, 0, hl),
        new THREE.Vector3(-hw, 0, hl),
    ]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
    const loop = new THREE.LineLoop(geo, mat);
    loop.renderOrder = 32;
    return { loop, mat };
}

function disposeLoop(loop: THREE.LineLoop | null): void {
    if (!loop) return;
    loop.removeFromParent();
    loop.geometry.dispose();
    (loop.material as THREE.Material).dispose();
}

/**
 * 60fps GPU Pick-and-Place, Swap-Arc & Seat-Lock Animator for Stage 3 Auto Placement.
 * Smoothly interpolates real 3D KiCad GLB component groups (and procedural 3D proxies
 * on fresh boards) with Big-to-Small wave stagger, opposite lateral swap arcs, parabolic
 * lift-and-seat motion, cyan landing outlines, and crisp emerald touchdown lock pulses.
 */
export class Pcb3dLivePlacementAnimator {
    private fxGroup: THREE.Group | null = null;
    private proxyGroup: THREE.Group | null = null;
    private proxyMeshes = new Map<string, THREE.Mesh>();
    private tweens = new Map<string, PartMotionTween>();
    private pulses: SeatPulseRing[] = [];
    private activeSurfaceY = 0.00085;
    private activeBottomY = -0.00085;

    private ensureGroups(scene: THREE.Scene) {
        if (!this.fxGroup) {
            this.fxGroup = new THREE.Group();
            this.fxGroup.name = '__arc_live_placement_fx__';
            scene.add(this.fxGroup);
        }
        if (!this.proxyGroup) {
            this.proxyGroup = new THREE.Group();
            this.proxyGroup.name = '__arc_live_placement_proxies__';
            scene.add(this.proxyGroup);
        }
        return { fxGroup: this.fxGroup, proxyGroup: this.proxyGroup };
    }

    public isActive(): boolean {
        return this.tweens.size > 0 || this.pulses.length > 0;
    }

    private clearFx(): void {
        for (const tw of this.tweens.values()) {
            disposeLoop(tw.targetGhost);
            tw.targetGhost = null;
        }
        for (const p of this.pulses) disposeLoop(p.mesh);
        this.pulses = [];
    }

    private clearProxies(): void {
        this.proxyMeshes.clear();
        if (this.proxyGroup) disposeThreeGroupChildren(this.proxyGroup);
    }

    public snapAllToFinal(clearProxies = false): void {
        for (const tw of this.tweens.values()) {
            tw.object.position.set(tw.to.x, tw.to.y, tw.to.z);
            tw.object.rotation.order = 'YXZ';
            tw.object.rotation.set(tw.to.rx, tw.to.ry, 0);
            tw.object.updateMatrix();
            tw.object.updateMatrixWorld(true);
        }
        this.clearFx();
        this.tweens.clear();
        if (clearProxies) this.clearProxies();
    }

    public dispose(): void {
        this.snapAllToFinal(true);
        for (const grp of [this.fxGroup, this.proxyGroup]) {
            if (!grp) continue;
            disposeThreeGroupChildren(grp);
            grp.removeFromParent();
        }
        this.fxGroup = null;
        this.proxyGroup = null;
    }

    public animateRealGlbMoves(params: {
        scene: THREE.Scene;
        moves: readonly Pcb3dFootprintMove[];
        snapshotFootprints: NonNullable<EcadLiveBuildSnapshot['footprints']>;
        boardToWorld: PcbBoardToWorldTransform;
        dynamicPartGroups: Map<string, DynamicPartGroupEntry>;
        componentBoxes: Map<string, THREE.Box3>;
        componentHighlightGeometries: Map<string, THREE.BufferGeometry>;
        poseMap: Map<string, InitialAndCurrentPose>;
        footprints?: readonly PcbFootprintMeta[];
        componentSides?: Map<string, 'top' | 'bottom'>;
        baseTopY: number;
        baseBotY: number;
        absScale: number;
    }): boolean {
        const {
            scene, moves, snapshotFootprints, boardToWorld, dynamicPartGroups,
            componentBoxes, componentHighlightGeometries, poseMap, footprints,
            componentSides, baseTopY, baseBotY, absScale,
        } = params;
        const { fxGroup } = this.ensureGroups(scene);
        this.clearProxies();
        this.activeSurfaceY = baseTopY + Math.max(0.03 * absScale, 0.00003);
        this.activeBottomY = baseBotY - Math.max(0.03 * absScale, 0.00003);

        const before = new Map<string, Pose3D>();
        for (const m of moves) {
            const key = m.reference.trim().toUpperCase();
            const dyn = dynamicPartGroups.get(key);
            if (!dyn) continue;
            before.set(key, {
                x: dyn.group.position.x, y: dyn.group.position.y, z: dyn.group.position.z,
                rx: dyn.group.rotation.x, ry: dyn.group.rotation.y,
            });
        }
        const sizeByRef = new Map<string, { w: number; l: number; area: number }>();
        for (const fp of snapshotFootprints) {
            const key = fp.reference.trim().toUpperCase();
            const w = Math.max(0.8, fp.width || 2.0) * absScale;
            const l = Math.max(0.8, fp.height || (fp as any).length || 2.0) * absScale;
            sizeByRef.set(key, { w, l, area: w * l });
        }

        applyLiveFootprintPosesTo3dScene({
            moves, boardToWorld, dynamicPartGroups, componentBoxes,
            componentHighlightGeometries, poseMap, footprints, componentSides,
        });

        const candidates: TweenCandidate[] = [];
        for (const m of moves) {
            const key = m.reference.trim().toUpperCase();
            const dyn = dynamicPartGroups.get(key);
            const prev = before.get(key);
            if (!dyn || !prev) continue;
            const to: Pose3D = {
                x: dyn.group.position.x, y: dyn.group.position.y, z: dyn.group.position.z,
                rx: dyn.group.rotation.x, ry: dyn.group.rotation.y,
            };
            const dist = Math.hypot(to.x - prev.x, to.z - prev.z);
            const rotDelta = Math.abs(wrapAngleDelta(prev.ry, to.ry)) + Math.abs(to.rx - prev.rx);
            if (dist < 0.00018 && rotDelta < 0.025) continue;
            const sz = sizeByRef.get(key) || { w: 2.2 * absScale, l: 2.2 * absScale, area: 4.8 * absScale * absScale };
            candidates.push({ refKey: key, object: dyn.group, from: prev, to, isBottom: m.side === 'bottom', ...sz, dist });
        }
        return this.enqueueTweens(fxGroup, candidates, absScale);
    }

    public animateProxyFootprints(params: {
        scene: THREE.Scene;
        snapshotFootprints: NonNullable<EcadLiveBuildSnapshot['footprints']>;
        boardToWorld: PcbBoardToWorldTransform;
        baseTopY: number;
        baseBotY: number;
        absScale: number;
        hideParts: boolean;
    }): boolean {
        const { scene, snapshotFootprints, boardToWorld, baseTopY, baseBotY, absScale, hideParts } = params;
        if (hideParts) {
            this.snapAllToFinal(true);
            return false;
        }
        const { fxGroup, proxyGroup } = this.ensureGroups(scene);
        this.activeSurfaceY = baseTopY + Math.max(0.03 * absScale, 0.00003);
        this.activeBottomY = baseBotY - Math.max(0.03 * absScale, 0.00003);

        const activeKeys = new Set<string>();
        const candidates: TweenCandidate[] = [];
        for (const fp of snapshotFootprints) {
            const key = fp.reference.trim().toUpperCase();
            if (!key) continue;
            activeKeys.add(key);
            const w = Math.max(0.0012, (fp.width || 2.5) * absScale);
            const l = Math.max(0.0012, (fp.height || (fp as any).length || 2.5) * absScale);
            const isConn = /^J|^CN|^CON/i.test(key);
            const isIc = /^U/i.test(key);
            const h = Math.max(0.0008, (fp.body_height && fp.body_height > 0.2 ? fp.body_height : isConn ? 4.5 : isIc ? 1.8 : 1.1) * absScale);
            const p = boardMmToWorld(fp.x, fp.y, boardToWorld);
            const isBottom = fp.layer === 'B.Cu';
            const to: Pose3D = {
                x: p.worldX, y: isBottom ? baseBotY - h * 0.5 : baseTopY + h * 0.5, z: p.worldZ,
                rx: isBottom ? Math.PI : 0, ry: ((fp.rotation_deg || 0) * Math.PI) / 180,
            };

            let mesh = this.proxyMeshes.get(key);
            if (!mesh) {
                mesh = new THREE.Mesh(
                    new THREE.BoxGeometry(w, h, l),
                    new THREE.MeshStandardMaterial({ color: isConn ? 0x22c55e : isIc ? 0x1e293b : 0x64748b, roughness: 0.42, metalness: 0.22 })
                );
                mesh.renderOrder = 25;
                const dropLift = Math.max(3.5 * absScale, 0.0035) * (isBottom ? -1 : 1);
                mesh.position.set(to.x, to.y + dropLift, to.z);
                mesh.rotation.order = 'YXZ';
                mesh.rotation.set(0, to.ry, 0);
                proxyGroup.add(mesh);
                this.proxyMeshes.set(key, mesh);
            }
            const prev: Pose3D = {
                x: mesh.position.x, y: mesh.position.y, z: mesh.position.z,
                rx: mesh.rotation.x, ry: mesh.rotation.y,
            };
            const dist = Math.hypot(to.x - prev.x, to.z - prev.z) + Math.abs(to.y - prev.y);
            if (dist < 0.00015 && Math.abs(wrapAngleDelta(prev.ry, to.ry)) < 0.025) {
                mesh.position.set(to.x, to.y, to.z);
                mesh.rotation.set(0, to.ry, 0);
                continue;
            }
            candidates.push({ refKey: key, object: mesh, from: prev, to, isBottom, w, l, area: w * l, dist });
        }

        for (const [k, mesh] of this.proxyMeshes.entries()) {
            if (!activeKeys.has(k)) {
                mesh.removeFromParent();
                mesh.geometry.dispose();
                (mesh.material as THREE.Material).dispose();
                this.proxyMeshes.delete(k);
                this.tweens.delete(k);
            }
        }
        return this.enqueueTweens(fxGroup, candidates, absScale);
    }

    private enqueueTweens(fxGroup: THREE.Group, candidates: TweenCandidate[], absScale: number): boolean {
        if (candidates.length === 0) return this.isActive();
        candidates.sort((a, b) => b.area - a.area);

        // Pairwise swap / path-crossing detection -> opposite lateral bezier curves + distinct hover altitudes
        const swapSign = new Float32Array(candidates.length);
        const swapLift = new Float32Array(candidates.length);
        const limit = Math.min(candidates.length, 96);
        for (let i = 0; i < limit; i++) {
            const a = candidates[i]!;
            if (a.dist < 1.2 * absScale || swapSign[i] !== 0) continue;
            for (let j = i + 1; j < limit; j++) {
                const b = candidates[j]!;
                if (b.dist < 1.2 * absScale || swapSign[j] !== 0 || a.isBottom !== b.isBottom) continue;
                const dSwap = Math.hypot(a.from.x - b.to.x, a.from.z - b.to.z) + Math.hypot(b.from.x - a.to.x, b.from.z - a.to.z);
                if (dSwap < (a.dist + b.dist) * 0.88) {
                    swapSign[i] = 1; swapSign[j] = -1;
                    swapLift[i] = 1.45; swapLift[j] = 0.85;
                    break;
                }
            }
        }

        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const maxStaggerMs = Math.min(200, candidates.length * 7);
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i]!;
            disposeLoop(this.tweens.get(c.refKey)?.targetGhost ?? null);

            c.object.position.set(c.from.x, c.from.y, c.from.z);
            c.object.rotation.order = 'YXZ';
            c.object.rotation.set(c.from.rx, c.from.ry, 0);
            c.object.updateMatrix();
            c.object.updateMatrixWorld(true);

            const dx = c.to.x - c.from.x;
            const dz = c.to.z - c.from.z;
            const planar = Math.hypot(dx, dz);
            let ctrlX = (c.from.x + c.to.x) * 0.5;
            let ctrlZ = (c.from.z + c.to.z) * 0.5;
            if (swapSign[i] !== 0 && planar > 1e-5) {
                // Keep swap arc tight so animated components never sweep outside the board perimeter
                const bow = Math.min(planar * 0.14, 2.0 * absScale) * swapSign[i];
                ctrlX += (-dz / planar) * bow;
                ctrlZ += (dx / planar) * bow;
            }
            const distMm = planar / Math.max(absScale, 1e-5);
            const liftY = Math.min(5.2, Math.max(1.4, distMm * 0.14)) * absScale * (swapLift[i] || 1.0);
            const staggerMs = (candidates.length > 1 ? i / (candidates.length - 1) : 0) * maxStaggerMs;
            const durationMs = Math.min(620, Math.max(360, 340 + distMm * 6.5));
            const surfaceY = c.isBottom ? this.activeBottomY : this.activeSurfaceY;

            let targetGhost: THREE.LineLoop | null = null;
            if (i < 120) {
                const { loop } = createRectLoop(c.w * 1.04, c.l * 1.04, 0x38bdf8, 0.42);
                loop.position.set(c.to.x, surfaceY, c.to.z);
                loop.rotation.y = c.to.ry;
                fxGroup.add(loop);
                targetGhost = loop;
            }

            this.tweens.set(c.refKey, {
                object: c.object, from: c.from, to: c.to, ctrlX, ctrlZ, liftY,
                isBottom: c.isBottom, startMs: nowMs + staggerMs, durationMs,
                footprintW: c.w, footprintL: c.l, surfaceY, targetGhost,
            });
        }
        return true;
    }

    public tick(nowMs: number): boolean {
        if (this.tweens.size === 0 && this.pulses.length === 0) return false;
        const done: string[] = [];
        for (const [key, tw] of this.tweens.entries()) {
            if (nowMs < tw.startMs) continue;
            const rawU = Math.min(1, Math.max(0, (nowMs - tw.startMs) / Math.max(1, tw.durationMs)));
            const u = easeInOutCubic(rawU);
            const inv = 1 - u;

            const x = inv * inv * tw.from.x + 2 * inv * u * tw.ctrlX + u * u * tw.to.x;
            const z = inv * inv * tw.from.z + 2 * inv * u * tw.ctrlZ + u * u * tw.to.z;
            const baseY = tw.from.y + (tw.to.y - tw.from.y) * u;
            const lift = Math.pow(Math.sin(Math.PI * rawU), 0.85) * tw.liftY;
            const y = tw.isBottom ? baseY - lift : baseY + lift;

            tw.object.position.set(x, y, z);
            tw.object.rotation.order = 'YXZ';
            tw.object.rotation.set(
                tw.from.rx + (tw.to.rx - tw.from.rx) * u,
                tw.from.ry + wrapAngleDelta(tw.from.ry, tw.to.ry) * u,
                0
            );
            tw.object.updateMatrix();
            tw.object.updateMatrixWorld(true);

            if (tw.targetGhost) {
                (tw.targetGhost.material as THREE.LineBasicMaterial).opacity = 0.45 * (1 - rawU * 0.75);
            }
            if (rawU >= 1) {
                tw.object.position.set(tw.to.x, tw.to.y, tw.to.z);
                tw.object.rotation.set(tw.to.rx, tw.to.ry, 0);
                tw.object.updateMatrix();
                tw.object.updateMatrixWorld(true);
                disposeLoop(tw.targetGhost);
                tw.targetGhost = null;
                if (this.fxGroup && this.pulses.length < 90) {
                    const { loop, mat } = createRectLoop(tw.footprintW * 1.06, tw.footprintL * 1.06, 0x10b981, 0.72);
                    loop.position.set(tw.to.x, tw.surfaceY, tw.to.z);
                    loop.rotation.y = tw.to.ry;
                    this.fxGroup.add(loop);
                    this.pulses.push({ mesh: loop, mat, startMs: nowMs, durationMs: 240 });
                }
                done.push(key);
            }
        }
        for (const k of done) this.tweens.delete(k);

        const alive: SeatPulseRing[] = [];
        for (const p of this.pulses) {
            const u = Math.min(1, Math.max(0, (nowMs - p.startMs) / p.durationMs));
            if (u >= 1) { disposeLoop(p.mesh); continue; }
            const sc = 1 + 0.28 * (1 - Math.pow(1 - u, 2));
            p.mesh.scale.set(sc, 1, sc);
            p.mat.opacity = 0.72 * (1 - u);
            alive.push(p);
        }
        this.pulses = alive;
        return this.tweens.size > 0 || this.pulses.length > 0;
    }
}
