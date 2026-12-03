import * as THREE from 'three';
import type { EcadNetlistData, PcbFootprintMeta, PcbLayerMeta } from '../../stores/ecad/ecadTypes';
import {
    parsePcbCopperPrimitives,
    type PcbCopperPrimitives,
    type PcbCopperSegment,
    type PcbCopperVia,
} from '../../stores/ecad/pcbSexpDiff';
import { distanceToSegment, netNamesMatch, normalizeNetName } from './ecadSchTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld, worldToBoardMm } from './pcb3dPlacementEngine';
import { resolveLivePadBoardMm } from './pcb3dRatsnestMath';

export interface Pcb3dNetCopperIndex {
    primitives: PcbCopperPrimitives;
    netToRefs: Map<string, Set<string>>;
    netToPads: Map<string, Array<{ ref: string; pin: string }>>;
    innerLayerOrder: string[];
}

export interface Pcb3dNetTracePickHit {
    netName: string;
    layer: string;
    kind: 'trace' | 'via';
    distance: number;
    xMm: number;
    yMm: number;
}

const _raycaster = new THREE.Raycaster();
const _ndcVec = new THREE.Vector2();

function extractBalancedFootprintBlocks(pcbText: string): string[] {
    const out: string[] = [];
    for (const prefix of ['(footprint', '(module']) {
        let idx = 0;
        while (idx < pcbText.length) {
            const hit = pcbText.indexOf(prefix, idx);
            if (hit === -1) break;
            const prev = hit > 0 ? pcbText[hit - 1] : '';
            if (prev && !/\s|\(/.test(prev)) {
                idx = hit + prefix.length;
                continue;
            }
            let depth = 0;
            let inStr = false;
            let esc = false;
            let end = hit;
            for (let i = hit; i < pcbText.length; i++) {
                const ch = pcbText[i];
                if (inStr) {
                    if (esc) esc = false;
                    else if (ch === '\\') esc = true;
                    else if (ch === '"') inStr = false;
                    continue;
                }
                if (ch === '"') {
                    inStr = true;
                    continue;
                }
                if (ch === '(') depth++;
                else if (ch === ')') {
                    depth--;
                    if (depth === 0) {
                        end = i + 1;
                        break;
                    }
                }
            }
            if (end > hit) {
                out.push(pcbText.slice(hit, end));
                idx = end;
            } else {
                idx = hit + prefix.length;
            }
        }
    }
    return out;
}

export function buildPcb3dNetCopperIndex(
    pcbText: string,
    pcbLayers?: readonly PcbLayerMeta[] | null
): Pcb3dNetCopperIndex {
    const primitives = parsePcbCopperPrimitives(pcbText);
    const netToRefs = new Map<string, Set<string>>();
    const netToPads = new Map<string, Array<{ ref: string; pin: string }>>();
    const innerLayersSet = new Set<string>();

    for (const l of pcbLayers || []) {
        if (/^In\d+\.Cu$/i.test(l.canonical_name)) {
            innerLayersSet.add(l.canonical_name);
        }
    }
    for (const s of primitives.segments) {
        if (/^In\d+\.Cu$/i.test(s.layer)) {
            innerLayersSet.add(s.layer);
        }
    }

    const innerLayerOrder = Array.from(innerLayersSet).sort((a, b) => {
        const na = Number.parseInt(a.replace(/\D+/g, ''), 10) || 1;
        const nb = Number.parseInt(b.replace(/\D+/g, ''), 10) || 1;
        return na - nb;
    });

    if (pcbText) {
        const padRe = /\(pad\s+"?([^"\s)]+)"?\s+[^\n()]*[\s\S]*?\(net\s+(\d+)(?:\s+"([^"]*)")?\)/g;
        for (const fpBlk of extractBalancedFootprintBlocks(pcbText)) {
            const refM =
                /\(property\s+"Reference"\s+"([^"]+)"/.exec(fpBlk) ||
                /\(fp_text\s+reference\s+"?([^"\s)]+)"?/.exec(fpBlk);
            const ref = refM?.[1]?.trim().toUpperCase();
            if (!ref) continue;

            padRe.lastIndex = 0;
            let pm: RegExpExecArray | null;
            while ((pm = padRe.exec(fpBlk)) !== null) {
                const pin = (pm[1] || '').trim().toUpperCase();
                const netId = Number.parseInt(pm[2] || '0', 10);
                const rawNet = pm[3] || primitives.netNames.get(netId) || '';
                const normKey = normalizeNetName(rawNet).toUpperCase();
                if (!normKey || normKey.startsWith('UNCONNECTED-')) continue;

                let refSet = netToRefs.get(normKey);
                if (!refSet) {
                    refSet = new Set<string>();
                    netToRefs.set(normKey, refSet);
                }
                refSet.add(ref);

                let padList = netToPads.get(normKey);
                if (!padList) {
                    padList = [];
                    netToPads.set(normKey, padList);
                }
                if (!padList.some((p) => p.ref === ref && p.pin === pin)) {
                    padList.push({ ref, pin });
                }
            }
        }
    }

    return {
        primitives,
        netToRefs,
        netToPads,
        innerLayerOrder,
    };
}

export function resolveConnectedRefsForNet(
    netName: string | null | undefined,
    netlist: EcadNetlistData | null | undefined,
    copperIndex: Pcb3dNetCopperIndex | null | undefined
): Set<string> {
    const out = new Set<string>();
    if (!netName) return out;

    const netObj = (netlist?.nets || []).find((n) => netNamesMatch(n.name, netName));
    for (const nd of netObj?.nodes || []) {
        if (nd.ref_des) out.add(nd.ref_des.trim().toUpperCase());
    }

    const normKey = normalizeNetName(netName).toUpperCase();
    const fromPcb = copperIndex?.netToRefs.get(normKey);
    if (fromPcb) {
        for (const r of fromPcb) out.add(r);
    }
    return out;
}

export function resolveConnectedPadsForNet(
    netName: string | null | undefined,
    netlist: EcadNetlistData | null | undefined,
    copperIndex: Pcb3dNetCopperIndex | null | undefined
): Array<{ ref: string; pin: string }> {
    const out: Array<{ ref: string; pin: string }> = [];
    if (!netName) return out;
    const seen = new Set<string>();

    const add = (refRaw: string, pinRaw: string) => {
        const ref = refRaw.trim().toUpperCase();
        const pin = pinRaw.trim().toUpperCase();
        if (!ref || !pin) return;
        const k = `${ref}::${pin}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ ref, pin });
    };

    const netObj = (netlist?.nets || []).find((n) => netNamesMatch(n.name, netName));
    for (const nd of netObj?.nodes || []) {
        if (nd.ref_des && nd.pin) add(nd.ref_des, nd.pin);
    }

    const normKey = normalizeNetName(netName).toUpperCase();
    const fromPcb = copperIndex?.netToPads.get(normKey);
    if (fromPcb) {
        for (const p of fromPcb) add(p.ref, p.pin);
    }
    return out;
}

export function refineBoardToWorldForCopper(
    boardToWorld: PcbBoardToWorldTransform
): PcbBoardToWorldTransform {
    let { scaleX, scaleZ, offsetX, offsetZ } = boardToWorld;
    if (Math.abs(Math.abs(scaleX) - 0.001) < 0.00004) {
        scaleX = Math.sign(scaleX || 1) * 0.001;
    }
    if (Math.abs(Math.abs(scaleZ) - 0.001) < 0.00004) {
        scaleZ = Math.sign(scaleZ || 1) * 0.001;
    }
    if (Math.abs(offsetX) < 0.00025) offsetX = 0;
    if (Math.abs(offsetZ) < 0.00025) offsetZ = 0;
    return {
        ...boardToWorld,
        scaleX,
        scaleZ,
        offsetX,
        offsetZ,
    };
}

export function resolveCopperLayerElevationY(
    layer: string,
    boardToWorld: PcbBoardToWorldTransform,
    innerLayerOrder: readonly string[] = []
): number {
    const spanY = Math.max(boardToWorld.topY - boardToWorld.bottomY, 0.0012);
    const topCopperY = boardToWorld.topY - spanY * 0.018;
    const bottomCopperY = boardToWorld.bottomY + spanY * 0.014;

    if (layer === 'B.Cu') return bottomCopperY;
    if (layer === 'F.Cu') return topCopperY;

    if (/^In\d+\.Cu$/i.test(layer)) {
        const idx = innerLayerOrder.findIndex((l) => l.toLowerCase() === layer.toLowerCase());
        const total = Math.max(innerLayerOrder.length, 2);
        const rank = idx >= 0 ? idx + 1 : Number.parseInt(layer.replace(/\D+/g, ''), 10) || 1;
        const frac = Math.min(0.88, Math.max(0.12, rank / (total + 1)));
        return topCopperY - frac * (topCopperY - bottomCopperY);
    }

    return topCopperY;
}

function vertexRoundKey(layer: string, xMm: number, yMm: number): string {
    return `${layer}|${Math.round(xMm * 200)}|${Math.round(yMm * 200)}`;
}

/**
 * Builds the 3D geometry group highlighting a net's actual routed copper traces (`F.Cu`, `In*.Cu`, `B.Cu`),
 * rounded vertex joints, multi-level plated through-hole vias, and connected soldering pads.
 */
export function buildPcb3dNetCopperHighlightGroup(params: {
    netName: string;
    mode: 'selected' | 'hover';
    copperIndex: Pcb3dNetCopperIndex | null;
    boardToWorld: PcbBoardToWorldTransform | null;
    footprints?: readonly PcbFootprintMeta[];
    netlist?: EcadNetlistData | null;
}): { group: THREE.Group; segmentCount: number; viaCount: number; centerWorld: THREE.Vector3 | null } {
    const { netName, mode, copperIndex, boardToWorld: rawBtw, footprints, netlist } = params;
    const group = new THREE.Group();
    group.name = mode === 'selected' ? '__arcPcb3dSelectedNetCopper__' : '__arcPcb3dHoveredNetCopper__';
    if (!rawBtw || !netName) {
        return { group, segmentCount: 0, viaCount: 0, centerWorld: null };
    }

    const btw = refineBoardToWorldForCopper(rawBtw);
    const absScale = Math.max(Math.abs(btw.scaleX), Math.abs(btw.scaleZ), 1e-4);
    const boardSpanY = Math.max(btw.topY - btw.bottomY, 0.0012);
    const traceHeight = Math.max(0.055 * absScale, boardSpanY * 0.036);
    const isHover = mode === 'hover';
    const renderOrderBase = isHover ? 14 : 11;

    const topTraceMat = new THREE.MeshStandardMaterial({
        color: isHover ? 0x2dd4bf : 0x10b981,
        emissive: isHover ? 0x0d9488 : 0x059669,
        emissiveIntensity: isHover ? 0.35 : 0.32,
        metalness: 0.25,
        roughness: 0.35,
        toneMapped: false,
        transparent: isHover,
        opacity: isHover ? 0.92 : 1.0,
        polygonOffset: true,
        polygonOffsetFactor: -2.2,
        polygonOffsetUnits: -2.2,
    });

    const bottomTraceMat = new THREE.MeshStandardMaterial({
        color: isHover ? 0x38bdf8 : 0x06b6d4,
        emissive: isHover ? 0x0284c7 : 0x0891b2,
        emissiveIntensity: isHover ? 0.35 : 0.32,
        metalness: 0.25,
        roughness: 0.35,
        toneMapped: false,
        transparent: isHover,
        opacity: isHover ? 0.92 : 1.0,
        polygonOffset: true,
        polygonOffsetFactor: -2.2,
        polygonOffsetUnits: -2.2,
    });

    const innerTraceMat = new THREE.MeshStandardMaterial({
        color: 0x34d399,
        emissive: 0x059669,
        emissiveIntensity: 0.32,
        metalness: 0.25,
        roughness: 0.35,
        toneMapped: false,
        transparent: isHover,
        opacity: isHover ? 0.92 : 1.0,
    });

    const viaBarrelMat = new THREE.MeshStandardMaterial({
        color: isHover ? 0xfbbf24 : 0xf59e0b,
        emissive: isHover ? 0xd97706 : 0xb45309,
        emissiveIntensity: 0.35,
        metalness: 0.35,
        roughness: 0.28,
        toneMapped: false,
    });

    const viaHoleMat = new THREE.MeshBasicMaterial({
        color: 0x090d14,
        toneMapped: false,
    });

    const padMat = new THREE.MeshStandardMaterial({
        color: isHover ? 0x5eead4 : 0x34d399,
        emissive: isHover ? 0x0d9488 : 0x059669,
        emissiveIntensity: 0.32,
        metalness: 0.28,
        roughness: 0.32,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2.4,
        polygonOffsetUnits: -2.4,
    });

    const innerOrder = copperIndex?.innerLayerOrder || [];
    const matchedSegments: PcbCopperSegment[] = [];
    const matchedVias: PcbCopperVia[] = [];

    if (copperIndex) {
        for (const s of copperIndex.primitives.segments) {
            if (netNamesMatch(s.netName, netName)) matchedSegments.push(s);
        }
        for (const v of copperIndex.primitives.vias) {
            if (netNamesMatch(v.netName, netName)) matchedVias.push(v);
        }
    }

    const accumBounds = new THREE.Box3();
    const placedVertices = new Set<string>();

    const layerMatFor = (layer: string) =>
        layer === 'B.Cu' ? bottomTraceMat : layer.startsWith('In') ? innerTraceMat : topTraceMat;

    const addVertexJointCap = (layer: string, xMm: number, yMm: number, widthMm: number, yPos: number) => {
        const vk = vertexRoundKey(layer, xMm, yMm);
        if (placedVertices.has(vk)) return;
        placedVertices.add(vk);
        const pt = boardMmToWorld(xMm, yMm, btw);
        const radiusWorld = Math.max(widthMm * absScale * 0.54, 0.075 * absScale);
        const capGeo = new THREE.CylinderGeometry(radiusWorld, radiusWorld, traceHeight, 14);
        const capMesh = new THREE.Mesh(capGeo, layerMatFor(layer));
        capMesh.position.set(pt.worldX, yPos, pt.worldZ);
        capMesh.userData = { ownsGeometry: true };
        capMesh.renderOrder = renderOrderBase;
        group.add(capMesh);
        accumBounds.expandByPoint(capMesh.position);
    };

    // 1. Build 3D routed copper trace ribbons + cylindrical vertex joints
    for (const seg of matchedSegments) {
        const p1 = boardMmToWorld(seg.x1, seg.y1, btw);
        const p2 = boardMmToWorld(seg.x2, seg.y2, btw);
        const dx = p2.worldX - p1.worldX;
        const dz = p2.worldZ - p1.worldZ;
        const len = Math.hypot(dx, dz);
        if (len <= 1e-7) continue;

        const baseLayerY = resolveCopperLayerElevationY(seg.layer, btw, innerOrder);
        const reliefSign = seg.layer === 'B.Cu' ? -1 : seg.layer === 'F.Cu' ? 1 : 0;
        const yPos = baseLayerY + reliefSign * traceHeight * 0.25;
        const widthWorld = Math.max(seg.width * absScale * 1.08, 0.15 * absScale);

        const segGeo = new THREE.BoxGeometry(len, traceHeight, widthWorld);
        const segMesh = new THREE.Mesh(segGeo, layerMatFor(seg.layer));
        segMesh.position.set((p1.worldX + p2.worldX) * 0.5, yPos, (p1.worldZ + p2.worldZ) * 0.5);
        segMesh.rotation.y = -Math.atan2(dz, dx);
        segMesh.userData = { ownsGeometry: true };
        segMesh.renderOrder = renderOrderBase;
        group.add(segMesh);

        addVertexJointCap(seg.layer, seg.x1, seg.y1, seg.width, yPos);
        addVertexJointCap(seg.layer, seg.x2, seg.y2, seg.width, yPos);
    }

    // 2. Build multi-level 3D vias (vertical barrel + top/bottom annular rings + center drill hole)
    for (const v of matchedVias) {
        const vp = boardMmToWorld(v.x, v.y, btw);
        const layerYs = (v.layers && v.layers.length >= 2 ? v.layers : ['F.Cu', 'B.Cu']).map((ln) =>
            resolveCopperLayerElevationY(ln, btw, innerOrder)
        );
        const minY = Math.min(...layerYs) - traceHeight * 0.45;
        const maxY = Math.max(...layerYs) + traceHeight * 0.45;
        const barrelH = Math.max(maxY - minY, boardSpanY);
        const midY = (minY + maxY) * 0.5;

        const outerR = Math.max(v.size * 0.5 * absScale * 1.08, 0.22 * absScale);
        const ringR = outerR * 1.14;
        const drillR = Math.min(outerR * 0.62, Math.max(v.drill * 0.5 * absScale, outerR * 0.36));

        const barrelGeo = new THREE.CylinderGeometry(outerR, outerR, barrelH, 18);
        const barrelMesh = new THREE.Mesh(barrelGeo, viaBarrelMat);
        barrelMesh.position.set(vp.worldX, midY, vp.worldZ);
        barrelMesh.userData = { ownsGeometry: true };
        barrelMesh.renderOrder = renderOrderBase + 1;
        group.add(barrelMesh);

        for (const endY of [minY + traceHeight * 0.2, maxY - traceHeight * 0.2]) {
            const ringGeo = new THREE.CylinderGeometry(ringR, ringR, traceHeight * 1.25, 18);
            const ringMesh = new THREE.Mesh(ringGeo, viaBarrelMat);
            ringMesh.position.set(vp.worldX, endY, vp.worldZ);
            ringMesh.userData = { ownsGeometry: true };
            ringMesh.renderOrder = renderOrderBase + 1;
            group.add(ringMesh);
        }

        const holeGeo = new THREE.CylinderGeometry(drillR, drillR, barrelH + traceHeight * 1.5, 14);
        const holeMesh = new THREE.Mesh(holeGeo, viaHoleMat);
        holeMesh.position.set(vp.worldX, midY, vp.worldZ);
        holeMesh.userData = { ownsGeometry: true };
        holeMesh.renderOrder = renderOrderBase + 2;
        group.add(holeMesh);

        accumBounds.expandByPoint(new THREE.Vector3(vp.worldX, midY, vp.worldZ));
    }

    // 3. Highlight connected component soldering pads so the trace visually terminates on the exact pads
    const connectedPads = resolveConnectedPadsForNet(netName, netlist, copperIndex);
    const fpMap = new Map<string, PcbFootprintMeta>();
    for (const fp of footprints || []) {
        fpMap.set(fp.reference.trim().toUpperCase(), fp);
    }

    const padPointsWorld: THREE.Vector3[] = [];
    for (const { ref, pin } of connectedPads) {
        const fp = fpMap.get(ref);
        if (!fp) continue;
        const padMeta = (fp.pads || []).find((p) => p.number.trim().toUpperCase() === pin);
        const padMm = resolveLivePadBoardMm(fp, pin);
        const pw = boardMmToWorld(padMm.x, padMm.y, btw);
        const isBottom = fp.side === 'bottom';
        const layerName = isBottom ? 'B.Cu' : 'F.Cu';
        const baseY = resolveCopperLayerElevationY(layerName, btw, innerOrder);
        const yPos = baseY + (isBottom ? -1 : 1) * traceHeight * 0.35;

        const wWorld = Math.max((padMeta?.w || 0.55) * absScale * 1.06, 0.22 * absScale);
        const hWorld = Math.max((padMeta?.h || 0.55) * absScale * 1.06, 0.22 * absScale);
        const padH = traceHeight * 1.3;

        let padGeo: THREE.BufferGeometry;
        if (padMeta?.shape === 'circle' || (padMeta?.drill && padMeta.drill > 0)) {
            const r = Math.max(wWorld, hWorld) * 0.5;
            const spanH = padMeta?.drill && padMeta.drill > 0 ? boardSpanY + traceHeight : padH;
            padGeo = new THREE.CylinderGeometry(r, r, spanH, 16);
        } else {
            padGeo = new THREE.BoxGeometry(wWorld, padH, hWorld);
        }

        const padMesh = new THREE.Mesh(padGeo, padMat);
        const meshY = padMeta?.drill && padMeta.drill > 0 ? btw.substrateMidY : yPos;
        padMesh.position.set(pw.worldX, meshY, pw.worldZ);
        if (padMeta?.angle) {
            padMesh.rotation.y = (padMeta.angle * Math.PI) / 180;
        }
        padMesh.userData = { ownsGeometry: true };
        padMesh.renderOrder = renderOrderBase + 1;
        group.add(padMesh);

        const pt3d = new THREE.Vector3(pw.worldX, meshY, pw.worldZ);
        padPointsWorld.push(pt3d);
        accumBounds.expandByPoint(pt3d);
    }

    // 4. Only if a net is completely unrouted (0 copper segments in .kicad_pcb), connect its pads with a 3D airwire strip
    if (matchedSegments.length === 0 && padPointsWorld.length >= 2) {
        for (let i = 0; i + 1 < padPointsWorld.length; i++) {
            const a = padPointsWorld[i]!;
            const b = padPointsWorld[i + 1]!;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dz = b.z - a.z;
            const len = Math.hypot(dx, dy, dz);
            if (len <= 1e-6) continue;
            const stripW = Math.max(0.16 * absScale, traceHeight);
            const geo = new THREE.BoxGeometry(len, traceHeight * 0.85, stripW);
            const mesh = new THREE.Mesh(geo, topTraceMat);
            mesh.position.set((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5);
            mesh.lookAt(b);
            mesh.rotateY(Math.PI * 0.5);
            mesh.userData = { ownsGeometry: true };
            mesh.renderOrder = renderOrderBase;
            group.add(mesh);
        }
    }

    const centerWorld = accumBounds.isEmpty() ? null : accumBounds.getCenter(new THREE.Vector3());
    return {
        group,
        segmentCount: matchedSegments.length,
        viaCount: matchedVias.length,
        centerWorld,
    };
}

/**
 * Raycasts from `(ndcX, ndcY)` against 3D multi-level vias and routed copper trace layers
 * so users can hover and click copper trace lines and vias directly in the 3D view.
 */
export function pickPcb3dNetTraceAtNdc(params: {
    ndcX: number;
    ndcY: number;
    camera: THREE.Camera;
    copperIndex: Pcb3dNetCopperIndex | null;
    boardToWorld: PcbBoardToWorldTransform | null;
    isXray: boolean;
    isolatedNet?: string | null;
}): Pcb3dNetTracePickHit | null {
    const { ndcX, ndcY, camera, copperIndex, boardToWorld: rawBtw, isXray, isolatedNet } = params;
    if (!copperIndex || !rawBtw) return null;
    const { segments, vias } = copperIndex.primitives;
    if (segments.length === 0 && vias.length === 0) return null;

    const btw = refineBoardToWorldForCopper(rawBtw);
    const absScale = Math.max(Math.abs(btw.scaleX), Math.abs(btw.scaleZ), 1e-4);

    _ndcVec.set(ndcX, ndcY);
    camera.updateMatrixWorld();
    _raycaster.setFromCamera(_ndcVec, camera);
    const ray = _raycaster.ray;

    const isTransparentBoard = isXray || Boolean(isolatedNet);
    const camAboveTop = ray.origin.y >= btw.substrateMidY;
    let bestHit: Pcb3dNetTracePickHit | null = null;
    let bestScoreDist = Infinity;

    // 1. Check 3D vias at top, mid, and bottom planes
    const viaPlanesY = isTransparentBoard
        ? [btw.topY, btw.substrateMidY, btw.bottomY]
        : [camAboveTop ? btw.topY : btw.bottomY];

    if (Math.abs(ray.direction.y) > 1e-6) {
        for (const planeY of viaPlanesY) {
            const t = (planeY - ray.origin.y) / ray.direction.y;
            if (t <= 0) continue;
            const wx = ray.origin.x + ray.direction.x * t;
            const wz = ray.origin.z + ray.direction.z * t;
            const ptMm = worldToBoardMm(wx, wz, btw);

            for (const v of vias) {
                if (!v.netName) continue;
                if (isolatedNet && !netNamesMatch(v.netName, isolatedNet)) continue;
                const dMm = Math.hypot(ptMm.xMm - v.x, ptMm.yMm - v.y);
                const pickRadiusMm = Math.max(v.size * 0.78, 0.48);
                if (dMm <= pickRadiusMm) {
                    const scoreDist = t + dMm * absScale * 0.25;
                    if (scoreDist < bestScoreDist) {
                        bestScoreDist = scoreDist;
                        bestHit = {
                            netName: v.netName,
                            layer: 'Via',
                            kind: 'via',
                            distance: t,
                            xMm: v.x,
                            yMm: v.y,
                        };
                    }
                }
            }
        }
    }

    // 2. Check routed copper segments across visible copper layers
    if (Math.abs(ray.direction.y) > 1e-6) {
        const layersToTest = new Set<string>();
        for (const s of segments) {
            if (!s.netName) continue;
            if (isolatedNet && !netNamesMatch(s.netName, isolatedNet)) continue;
            if (!isTransparentBoard) {
                if (camAboveTop && s.layer !== 'F.Cu') continue;
                if (!camAboveTop && s.layer !== 'B.Cu') continue;
            }
            layersToTest.add(s.layer);
        }

        for (const layer of layersToTest) {
            const layerY = resolveCopperLayerElevationY(layer, btw, copperIndex.innerLayerOrder);
            const t = (layerY - ray.origin.y) / ray.direction.y;
            if (t <= 0) continue;
            const wx = ray.origin.x + ray.direction.x * t;
            const wz = ray.origin.z + ray.direction.z * t;
            const ptMm = worldToBoardMm(wx, wz, btw);

            for (const s of segments) {
                if (s.layer !== layer || !s.netName) continue;
                if (isolatedNet && !netNamesMatch(s.netName, isolatedNet)) continue;
                const tolMm = Math.max(s.width * 0.95, 0.42);
                if (
                    ptMm.xMm < Math.min(s.x1, s.x2) - tolMm ||
                    ptMm.xMm > Math.max(s.x1, s.x2) + tolMm ||
                    ptMm.yMm < Math.min(s.y1, s.y2) - tolMm ||
                    ptMm.yMm > Math.max(s.y1, s.y2) + tolMm
                ) {
                    continue;
                }
                const dMm = distanceToSegment(ptMm.xMm, ptMm.yMm, s.x1, s.y1, s.x2, s.y2);
                if (dMm <= tolMm) {
                    const scoreDist = t + dMm * absScale * 0.35;
                    if (scoreDist < bestScoreDist) {
                        bestScoreDist = scoreDist;
                        bestHit = {
                            netName: s.netName,
                            layer: s.layer,
                            kind: 'trace',
                            distance: t,
                            xMm: ptMm.xMm,
                            yMm: ptMm.yMm,
                        };
                    }
                }
            }
        }
    }

    return bestHit;
}
