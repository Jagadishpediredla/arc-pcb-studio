import * as THREE from 'three';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    ALL_POWER_RAILS_KEY,
    buildFieldDataTexture,
    type PowerThermalSimResult,
    type SimOverlayMode,
    type SimFlowSegment,
    type SimRailSummary,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';
import { renderSignalOverlay } from './pcb3dSignalOverlay';

export * from './pcb3dPowerThermalTypes';

function buildCornerQuadGeometry(
    x0Mm: number,
    y0Mm: number,
    x1Mm: number,
    y1Mm: number,
    worldY: number,
    b2w: PcbBoardToWorldTransform
): THREE.BufferGeometry {
    const p00 = boardMmToWorld(x0Mm, y0Mm, b2w);
    const p10 = boardMmToWorld(x1Mm, y0Mm, b2w);
    const p11 = boardMmToWorld(x1Mm, y1Mm, b2w);
    const p01 = boardMmToWorld(x0Mm, y1Mm, b2w);

    const positions = new Float32Array([
        p00.worldX, worldY, p00.worldZ,
        p10.worldX, worldY, p10.worldZ,
        p11.worldX, worldY, p11.worldZ,
        p01.worldX, worldY, p01.worldZ,
    ]);
    const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const indices = [0, 1, 2, 0, 2, 3];

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

export function resolveLayerWorldY(
    layerName: string,
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number
): number {
    const norm = layerName.trim();
    if (norm === 'F.Cu' || norm === stackupLayers[0]) {
        return b2w.topY + surfaceLift;
    }
    if (norm === 'B.Cu' || norm === stackupLayers[stackupLayers.length - 1]) {
        return b2w.bottomY - surfaceLift;
    }
    const idx = stackupLayers.indexOf(norm);
    const n = Math.max(stackupLayers.length - 1, 1);
    const frac = idx >= 0 ? idx / n : 0.5;
    return b2w.topY - frac * (b2w.topY - b2w.bottomY);
}

const FLOW_VERTEX_SHADER = /* glsl */ `
attribute float aAlong;
attribute float aAcross;
attribute float aStrength;
varying float vAlong;
varying float vAcross;
varying float vStrength;

void main() {
    vAlong = aAlong;
    vAcross = aAcross;
    vStrength = aStrength;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FLOW_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
varying float vAlong;
varying float vAcross;
varying float vStrength;

void main() {
    float edgeFade = 1.0 - smoothstep(0.28, 0.5, abs(vAcross));
    float speed = 2.6 + vStrength * 3.4;
    float phase = fract(vAlong * 0.45 - uTime * speed);
    float pulse = smoothstep(0.0, 0.16, phase) * (1.0 - smoothstep(0.32, 0.72, phase));
    float baseTrack = 0.24 + vStrength * 0.26;
    float intensity = baseTrack + pulse * (0.65 + vStrength * 0.55);

    vec3 lowCol = vec3(0.05, 0.72, 0.92);
    vec3 midCol = vec3(0.96, 0.65, 0.08);
    vec3 highCol = vec3(0.99, 0.27, 0.32);
    vec3 baseCol = mix(lowCol, midCol, smoothstep(0.15, 0.65, vStrength));
    baseCol = mix(baseCol, highCol, smoothstep(0.65, 1.0, vStrength));
    vec3 glowCol = mix(baseCol, vec3(0.99, 0.97, 0.85), pulse * 0.62);

    float alpha = clamp(edgeFade * intensity, 0.0, 0.96);
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(glowCol, alpha);
}
`;

function buildFlowRibbonsMesh(
    segments: readonly SimFlowSegment[],
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number
): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } | null {
    if (segments.length === 0) return null;

    const absScale = Math.max(Math.abs(b2w.scaleX), Math.abs(b2w.scaleZ), 1e-4);
    const vertCount = segments.length * 4;
    const positions = new Float32Array(vertCount * 3);
    const along = new Float32Array(vertCount);
    const across = new Float32Array(vertCount);
    const strength = new Float32Array(vertCount);
    const indices: number[] = [];

    let vBase = 0;
    for (const seg of segments) {
        const w1 = boardMmToWorld(seg.x1, seg.y1, b2w);
        const w2 = boardMmToWorld(seg.x2, seg.y2, b2w);
        const dx = w2.worldX - w1.worldX;
        const dz = w2.worldZ - w1.worldZ;
        const worldLen = Math.hypot(dx, dz);
        if (worldLen < 1e-6) continue;

        const lenMm = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
        const nx = -dz / worldLen;
        const nz = dx / worldLen;
        const halfW = Math.max(seg.widthMm, 0.22) * 0.62 * absScale;
        const y = resolveLayerWorldY(seg.layerName, stackupLayers, b2w, surfaceLift * 1.35);

        const base = vBase * 3;
        positions[base] = w1.worldX + nx * halfW;
        positions[base + 1] = y;
        positions[base + 2] = w1.worldZ + nz * halfW;

        positions[base + 3] = w1.worldX - nx * halfW;
        positions[base + 4] = y;
        positions[base + 5] = w1.worldZ - nz * halfW;

        positions[base + 6] = w2.worldX - nx * halfW;
        positions[base + 7] = y;
        positions[base + 8] = w2.worldZ - nz * halfW;

        positions[base + 9] = w2.worldX + nx * halfW;
        positions[base + 10] = y;
        positions[base + 11] = w2.worldZ + nz * halfW;

        along[vBase] = 0;
        along[vBase + 1] = 0;
        along[vBase + 2] = lenMm;
        along[vBase + 3] = lenMm;

        across[vBase] = 0.5;
        across[vBase + 1] = -0.5;
        across[vBase + 2] = -0.5;
        across[vBase + 3] = 0.5;

        const s = seg.currentNorm;
        strength[vBase] = s;
        strength[vBase + 1] = s;
        strength[vBase + 2] = s;
        strength[vBase + 3] = s;

        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
    }

    if (indices.length === 0) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, vBase * 3), 3));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along.subarray(0, vBase), 1));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(across.subarray(0, vBase), 1));
    geo.setAttribute('aStrength', new THREE.BufferAttribute(strength.subarray(0, vBase), 1));
    geo.setIndex(indices);

    const material = new THREE.ShaderMaterial({
        vertexShader: FLOW_VERTEX_SHADER,
        fragmentShader: FLOW_FRAGMENT_SHADER,
        uniforms: {
            uTime: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
    });

    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'pcb3d_power_flow_ribbons';
    mesh.renderOrder = 38;
    mesh.raycast = () => {};
    return { mesh, material };
}

export function createHotspotBadgeSprite(
    label: string,
    accentHex: string,
    worldScale: number
): { sprite: THREE.Sprite; tex: THREE.CanvasTexture; mat: THREE.SpriteMaterial } | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 68;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#161B24';
    ctx.beginPath();
    ctx.roundRect(8, 8, 240, 52, 12);
    ctx.fill();

    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(30, 34, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#F8FAFC';
    ctx.font = '600 24px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, 46, 35, 190);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(worldScale * 2.8, worldScale * 0.74, 1);
    sprite.renderOrder = 55;
    sprite.raycast = () => {};
    return { sprite, tex, mat };
}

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
            boardToWorld,
            enabled,
        } = params;
        if (!enabled || !result || !boardToWorld) {
            this.group.visible = false;
            this.animated = false;
            return;
        }

        this.group.visible = true;
        const boardThick = Math.max(Math.abs(boardToWorld.topY - boardToWorld.bottomY), 0.0005);
        const surfaceLift = Math.max(boardThick * 0.14, 0.00024);
        const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);

        if (mode === 'sig_buses' || mode === 'sig_impedance' || mode === 'sig_crosstalk') {
            this.animated = renderSignalOverlay({
                group: this.group,
                disposables: this.disposables,
                flowMaterials: this.flowMaterials,
                result,
                mode,
                signalFilter,
                selectedSignalNet,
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

            // Peak thermal markers (top 3 hottest parts or hot_spots)
            const markers: Array<{ label: string; at: [number, number]; side: string; color: string }> = [];
            for (const p of result.thermal.parts.slice(0, 3)) {
                if (p.at) {
                    const color = p.status === 'over' ? '#EF4444' : p.status === 'near' ? '#F59E0B' : '#38BDF8';
                    markers.push({ label: `${p.refdes} ${p.tjC.toFixed(1)}°C`, at: p.at, side: p.side, color });
                }
            }
            if (markers.length === 0 && result.thermal.tMaxAt) {
                markers.push({
                    label: `${result.thermal.tMaxC.toFixed(1)}°C`,
                    at: result.thermal.tMaxAt,
                    side: 'top',
                    color: '#F59E0B',
                });
            }
            for (const mk of markers) {
                const w = boardMmToWorld(mk.at[0], mk.at[1], boardToWorld);
                const yBase = mk.side === 'bottom' ? boardToWorld.bottomY - surfaceLift * 3 : boardToWorld.topY + surfaceLift * 3;
                const badge = createHotspotBadgeSprite(mk.label, mk.color, Math.max(absScale * 3.8, 0.004));
                if (badge) {
                    badge.sprite.position.set(w.worldX, yBase + (mk.side === 'bottom' ? -absScale * 2.5 : absScale * 2.5), w.worldZ);
                    this.group.add(badge.sprite);
                    this.disposables.push(badge.tex, badge.mat);
                }
            }
        } else if ((mode === 'ir_drop' || mode === 'current_density') && targetRails.length > 0) {
            const pal = mode === 'ir_drop' ? 'ir_drop' : 'current_density';
            for (const rail of targetRails) {
                for (const lf of rail.layerFields) {
                    const buf = mode === 'ir_drop' ? lf.dropNorm : lf.jNorm;
                    const x1 = lf.x0 + lf.nx * lf.cellMm;
                    const y1 = lf.y0 + lf.ny * lf.cellMm;
                    const worldY = resolveLayerWorldY(lf.layerName, result.stackupLayers, boardToWorld, surfaceLift);
                    const tex = buildFieldDataTexture(buf, lf.nx, lf.ny, pal, 224);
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

                if (mode === 'ir_drop') {
                    const dropLoads = rail.loads
                        .filter((ld) => ld.at && ld.dropMv !== null && ld.dropMv >= 1.0)
                        .sort((a, b) => (b.dropMv ?? 0) - (a.dropMv ?? 0))
                        .slice(0, targetRails.length > 1 ? 1 : 2);
                    for (const ld of dropLoads) {
                        const w = boardMmToWorld(ld.at![0], ld.at![1], boardToWorld);
                        const mv = ld.dropMv ?? 0;
                        const badgeColor = mv >= 50 ? '#EF4444' : mv >= 15 ? '#F59E0B' : '#10B981';
                        const badge = createHotspotBadgeSprite(
                            `${ld.refdes} -${mv.toFixed(1)}mV`,
                            badgeColor,
                            Math.max(absScale * 3.4, 0.0036)
                        );
                        if (badge) {
                            badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                            this.group.add(badge.sprite);
                            this.disposables.push(badge.tex, badge.mat);
                        }
                    }
                } else {
                    const viaGeo = new THREE.CylinderGeometry(absScale * 0.35, absScale * 0.35, boardThick * 1.15, 12);
                    const viaNormalMat = new THREE.MeshBasicMaterial({ color: 0x06b6d4 });
                    const viaOverMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
                    this.disposables.push(viaGeo, viaNormalMat, viaOverMat);
                    for (const via of rail.topVias.slice(0, 6)) {
                        const w = boardMmToWorld(via.at[0], via.at[1], boardToWorld);
                        const mesh = new THREE.Mesh(viaGeo, via.overCapacity ? viaOverMat : viaNormalMat);
                        mesh.position.set(w.worldX, (boardToWorld.topY + boardToWorld.bottomY) * 0.5, w.worldZ);
                        mesh.renderOrder = 40;
                        mesh.raycast = () => {};
                        this.group.add(mesh);
                    }
                }
            }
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

