import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PcbFootprintMeta } from '../../stores/ecadStore';
import {
    applyPcbSurfaceStackupRelief,
    applySurfaceLayerMaterialTuning,
    classifyPcbSurfaceLayer,
    isCopperTraceMeshName,
    preparePcbMaterialPreserveSoldermask,
    widenOuterCopperTraceGeometries,
    type PcbSurfaceLayer,
} from './pcb3dCopperEnhancer';

export interface BatchedModelStats {
    group: THREE.Group;
    originalDrawCalls: number;
    batchedDrawCalls: number;
    totalTriangles: number;
    componentBoxes: Map<string, THREE.Box3>;
    componentHighlightGeometries: Map<string, THREE.BufferGeometry>;
    componentSides: Map<string, 'top' | 'bottom'>;
    substrateBox: THREE.Box3;
    boardToWorld: {
        scaleX: number;
        scaleZ: number;
        offsetX: number;
        offsetZ: number;
        topY: number;
        bottomY: number;
        substrateMidY: number;
    };
    dynamicPartGroups: Map<string, { group: THREE.Group; center: THREE.Vector3; side: "top" | "bottom" }>;
}

export interface BatchPcbOptions {
    knownRefs?: Iterable<string>;
    pcbFootprints?: PcbFootprintMeta[];
    dynamicRefs?: ReadonlySet<string>;
    pcbBoardBounds?: { min_x: number; max_x: number; min_y: number; max_y: number } | null;
}

const IGNORED_NODE_NAMES = new Set([
    '',
    'SCENE',
    'ROOTNODE',
    'ROOT',
    'BOARD',
    'PCB',
    'WORLD',
    'DEFAULT',
]);

/**
 * CAD package/primitive prefixes that appear on child STEP sub-meshes inside KiCad GLB exports
 * and must NEVER be mistaken for a component reference designator.
 */
const NON_COMPONENT_PREFIXES = new Set([
    'PIN',
    'PAD',
    'PADS',
    'LEAD',
    'BODY',
    'SOLID',
    'SHAPE',
    'PART',
    'MESH',
    'NODE',
    'OBJECT',
    'GROUP',
    'STEP',
    'MODEL',
    'PACKAGE',
    'FOOTPRINT',
    'SOT',
    'SOIC',
    'SOP',
    'SSOP',
    'TSSOP',
    'MSOP',
    'VSOP',
    'QFP',
    'LQFP',
    'TQFP',
    'PQFP',
    'QFN',
    'DFN',
    'VQFN',
    'WQFN',
    'BGA',
    'FBGA',
    'TFBGA',
    'LGA',
    'DIP',
    'PDIP',
    'SIP',
    'SOJ',
    'PLCC',
    'TO',
    'DPAK',
    'D2PAK',
    'SOD',
    'SMA',
    'SMB',
    'SMC',
    'MELF',
    'DO',
    'AXIAL',
    'RADIAL',
    'SMD',
    'THT',
    'NPTH',
    'PTH',
    'VIA',
    'TRACK',
    'TRACE',
    'ZONE',
    'COPPER',
    'MASK',
    'SILK',
    'SILKSCREEN',
    'FAB',
    'COURTYARD',
    'EDGE',
    'CUTS',
    'DRILL',
    'HOLE',
    'MOUNT',
    'FIDUCIAL',
    'LAYER',
    'TOP',
    'BOTTOM',
    'FRONT',
    'BACK',
    'INNER',
    'IN',
    'FCU',
    'BCU',
    'MAT',
    'MATERIAL',
    'COLOR',
    'SURF',
    'SURFACE',
    'FACE',
    'SHELL',
    'COMPOUND',
    'COMP',
    'EXTRUDE',
    'REVOLVE',
    'FILLET',
    'CHAMFER',
    'CUT',
    'FUSION',
    'COMMON',
    'SECTION',
    'LINE',
    'CIRCLE',
    'ARC',
    'POLY',
    'POLYGON',
    'TEXT',
    'CHAR',
    'ESP',
    'STM',
    'NRF',
    'RP',
    'MCU',
    'BRD',
    'DEV',
    'REV',
    'HUB',
    'KIT',
]);

/**
 * KiCad GLB board-level layer suffixes (FR4 substrate, copper pours/traces, pads, vias,
 * soldermask, solderpaste, board outline). These meshes belong to the PCB substrate/copper
 * stackup and must NEVER be classified as hoverable/hideable 3D components.
 */
function isBoardLayerNodeName(rawName: string): boolean {
    const base = rawName.trim().replace(/_\d+$/, '');
    if (!base) return false;
    return /_(pcb|board|substrate|fr4|copper|cu|f_cu|b_cu|in\d+_cu|pad|pads|via|vias|soldermask|mask|f_mask|b_mask|paste|f_paste|b_paste|edge_cuts|zone|pour|silkscreen)$/i.test(base);
}

/**
 * Extracts a clean schematic/PCB reference designator (e.g. "U1", "R12", "C4", "J1", "SW1")
 * from a GLTF node name, or returns null if the name is a CAD primitive / package token.
 */
function extractCandidateRefFromNodeName(
    rawName: string,
    knownRefsUpper: Set<string>
): { ref: string; isKnown: boolean } | null {
    const trimmed = rawName.trim();
    if (!trimmed || IGNORED_NODE_NAMES.has(trimmed.toUpperCase())) return null;
    if (isBoardLayerNodeName(trimmed)) return null;

    // 1. Direct match against known netlist / PCB footprint references
    if (knownRefsUpper.size > 0) {
        const upper = trimmed.toUpperCase();
        if (knownRefsUpper.has(upper)) {
            return { ref: upper, isKnown: true };
        }
        // Check delimited tokens within the node name (e.g. "U1_ESP32", "Footprint_R12_0603", "J1:Conn")
        const tokens = upper.split(/[^A-Z0-9]+/).filter(Boolean);
        for (const tok of tokens) {
            if (knownRefsUpper.has(tok)) {
                return { ref: tok, isKnown: true };
            }
        }
        // When authoritative PCB footprint references are loaded, never invent fake component
        // refs from unrelated board/project wrapper names (e.g. "ESP32_S3_Motor_RS485_Hub").
        return null;
    }

    // 2. Heuristic match for standard ECAD reference designators (fallback only when no PCB metadata exists)
    // e.g. "U1", "U1_1", "U1_ESP32", "R14", "C22_0402", "J3:PinHeader"
    const match = trimmed.match(/^([A-Za-z]{1,4}\d+)(?:$|[_:\-\s./(])/);
    if (!match) return null;

    const candidate = match[1]!.toUpperCase();
    const prefix = candidate.replace(/\d+$/, '');
    if (NON_COMPONENT_PREFIXES.has(prefix)) {
        return null;
    }

    return {
        ref: candidate,
        isKnown: knownRefsUpper.has(candidate),
    };
}

/**
 * Walks TOP-DOWN from the scene root's children down to `mesh` so that parent footprint
 * nodes (like `U1` or `J2`) always take precedence over child STEP model primitives (like `Pin1` or `SOT23`).
 */
function findComponentRefName(
    mesh: THREE.Object3D,
    root: THREE.Object3D,
    knownRefsUpper: Set<string>
): string | null {
    // KiCad board-level layer meshes (FR4 substrate, copper pours/traces, pads, vias, soldermask)
    // are NEVER 3D component bodies even if the project filename starts with an alphanumeric token.
    if (isBoardLayerNodeName(mesh.name || '')) {
        return null;
    }

    const chain: THREE.Object3D[] = [];
    let curr: THREE.Object3D | null = mesh;
    while (curr && curr !== root) {
        chain.push(curr);
        curr = curr.parent;
    }

    let firstHeuristicRef: string | null = null;
    // Traverse top-down (from highest ancestor under `root` down to `mesh`),
    // skipping the single top-level GLB project wrapper group (e.g. `ESP32_S3_Motor_RS485_Hub`).
    for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i]!;
        if (
            node.parent === root &&
            root.children.length === 1 &&
            !(node instanceof THREE.Mesh) &&
            node.children.length > 1
        ) {
            continue;
        }
        const nodeName = node.name;
        if (!nodeName) continue;
        if (isBoardLayerNodeName(nodeName)) {
            return null;
        }
        const parsed = extractCandidateRefFromNodeName(nodeName, knownRefsUpper);
        if (parsed) {
            if (parsed.isKnown) {
                return parsed.ref;
            }
            if (!firstHeuristicRef) {
                firstHeuristicRef = parsed.ref;
            }
        }
    }

    return firstHeuristicRef;
}

function hasMaterialTextures(mat: THREE.Material): boolean {
    const anyMat = mat as any;
    return Boolean(
        anyMat.map ||
            anyMat.normalMap ||
            anyMat.roughnessMap ||
            anyMat.metalnessMap ||
            anyMat.emissiveMap ||
            anyMat.aoMap
    );
}

/**
 * Optimizes KiCad GLTF materials for real-time 60fps WebGL rendering:
 * - Forces `THREE.FrontSide` (KiCad exports `doubleSided: true` on closed CAD solids, doubling GPU fragment/vertex load)
 * - Converts near-opaque alpha-blended layers (like KiCad's 0.85–0.95 opacity solder mask) to opaque with `depthWrite: true`
 *   so hardware Early-Z depth rejection culls buried copper tracks/zones instead of overdrawing the entire board.
 */
function optimizePcbMaterial(mat: THREE.Material): THREE.Material {
    return preparePcbMaterialPreserveSoldermask(mat);
}

function materialSignature(mat: THREE.Material): string {
    const anyMat = mat as any;
    if (hasMaterialTextures(mat)) {
        return `uuid:${mat.uuid}`;
    }
    const color = anyMat.color?.getHexString?.() || 'ffffff';
    const emissive = anyMat.emissive?.getHexString?.() || '000000';
    const r = Number(anyMat.roughness ?? 1).toFixed(2);
    const m = Number(anyMat.metalness ?? 0).toFixed(2);
    const o = Number(mat.opacity ?? 1).toFixed(2);
    const tr = mat.transparent ? 1 : 0;
    const vc = mat.vertexColors ? 1 : 0;
    return `${mat.type}:${color}:${emissive}:${r}:${m}:${o}:${tr}:${vc}:${mat.alphaTest}`;
}

function countTriangles(geo: THREE.BufferGeometry): number {
    if (geo.index) return geo.index.count / 3;
    const pos = geo.getAttribute('position');
    return pos ? pos.count / 3 : 0;
}

const _normalMat = new THREE.Matrix3();

/**
 * Clones only essential attributes (`position`, `normal`, and optional `uv`/`color`) and transforms
 * vertices in-place without calling `BufferGeometry.applyMatrix4()` (which redundantly recomputes
 * boundingBox and boundingSphere on each of the 10,000+ tiny sub-meshes prior to merging).
 */
function cloneAndTransformGeometryFast(
    geo: THREE.BufferGeometry,
    matrixWorld: THREE.Matrix4,
    keepUvs: boolean,
    keepColors: boolean
): THREE.BufferGeometry {
    const out = new THREE.BufferGeometry();
    if (geo.index) {
        out.setIndex(geo.index.clone());
    }

    const srcPos = geo.getAttribute('position');
    const posCount = srcPos.count;
    const dstPosArr = new Float32Array(posCount * 3);
    const e = matrixWorld.elements;
    const m00 = e[0], m01 = e[4], m02 = e[8], m03 = e[12];
    const m10 = e[1], m11 = e[5], m12 = e[9], m13 = e[13];
    const m20 = e[2], m21 = e[6], m22 = e[10], m23 = e[14];

    for (let i = 0; i < posCount; i++) {
        const rawX = srcPos.getX(i);
        const rawY = srcPos.getY(i);
        const rawZ = srcPos.getZ(i);
        const x = Number.isFinite(rawX) ? rawX : 0;
        const y = Number.isFinite(rawY) ? rawY : 0;
        const z = Number.isFinite(rawZ) ? rawZ : 0;
        const idx = i * 3;
        const tx = m00 * x + m01 * y + m02 * z + m03;
        const ty = m10 * x + m11 * y + m12 * z + m13;
        const tz = m20 * x + m21 * y + m22 * z + m23;
        dstPosArr[idx] = Number.isFinite(tx) ? tx : 0;
        dstPosArr[idx + 1] = Number.isFinite(ty) ? ty : 0;
        dstPosArr[idx + 2] = Number.isFinite(tz) ? tz : 0;
    }
    out.setAttribute('position', new THREE.BufferAttribute(dstPosArr, 3));

    const srcNorm = geo.getAttribute('normal');
    if (srcNorm && srcNorm.count === posCount) {
        _normalMat.getNormalMatrix(matrixWorld);
        const ne = _normalMat.elements;
        const n00 = ne[0], n01 = ne[3], n02 = ne[6];
        const n10 = ne[1], n11 = ne[4], n12 = ne[7];
        const n20 = ne[2], n21 = ne[5], n22 = ne[8];
        const dstNormArr = new Float32Array(posCount * 3);

        for (let i = 0; i < posCount; i++) {
            const nx = srcNorm.getX(i);
            const ny = srcNorm.getY(i);
            const nz = srcNorm.getZ(i);
            let tx = n00 * nx + n01 * ny + n02 * nz;
            let ty = n10 * nx + n11 * ny + n12 * nz;
            let tz = n20 * nx + n21 * ny + n22 * nz;
            const len = Math.hypot(tx, ty, tz);
            if (len > 1e-6) {
                tx /= len;
                ty /= len;
                tz /= len;
            }
            const idx = i * 3;
            dstNormArr[idx] = tx;
            dstNormArr[idx + 1] = ty;
            dstNormArr[idx + 2] = tz;
        }
        out.setAttribute('normal', new THREE.BufferAttribute(dstNormArr, 3));
    }

    if (keepUvs) {
        const srcUv = geo.getAttribute('uv');
        if (srcUv) out.setAttribute('uv', srcUv.clone());
    }
    if (keepColors) {
        const srcCol = geo.getAttribute('color');
        if (srcCol) out.setAttribute('color', srcCol.clone());
    }

    return out;
}

interface MeshEntry {
    geo: THREE.BufferGeometry;
    mat: THREE.Material;
    matrixWorld: THREE.Matrix4;
    worldCenter: THREE.Vector3;
    worldBox: THREE.Box3;
    triangles: number;
    refName: string | null;
    meshName: string;
}

/**
 * Merges thousands of individual KiCad GLB mesh primitives into GPU-friendly batches:
 * 1. Uses `THREE.InstancedMesh` for heavily repeated component geometries (pins, passives, pads)
 *    sharing the same underlying `BufferGeometry` + `Material` to avoid duplicating vertex RAM/VRAM.
 * 2. Strips unused `uv`/`tangent` attributes and merges remaining static meshes by material,
 *    splitting very large material buckets (> 25k triangles) into spatial quadrants so Three.js
 *    frustum culling skips off-screen geometry when zoomed in.
 * 3. Builds per-component merged highlight geometries (`componentHighlightGeometries`) and
 *    top/bottom side classifications (`componentSides`) so clicking any component in the Inspector
 *    directly colors its 3D geometry and smoothly rotates the camera to the proper board side.
 */
export function batchStaticPcbMeshes(
    root: THREE.Object3D,
    options: BatchPcbOptions = {}
): BatchedModelStats {
    root.updateWorldMatrix(true, true);

    const knownRefsUpper = new Set<string>();
    if (options.knownRefs) {
        for (const r of options.knownRefs) {
            if (r) knownRefsUpper.add(r.trim().toUpperCase());
        }
    }
    const pcbFootprints = options.pcbFootprints || [];
    const footprintMap = new Map<string, PcbFootprintMeta>();
    for (const fp of pcbFootprints) {
        const key = fp.reference.trim().toUpperCase();
        knownRefsUpper.add(key);
        footprintMap.set(key, fp);
    }

    const componentBoxes = new Map<string, THREE.Box3>();
    const componentSides = new Map<string, 'top' | 'bottom'>();
    const componentGeoLists = new Map<string, THREE.BufferGeometry[]>();
    const instanceGroups = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.Material; entries: MeshEntry[] }>();
    const allSourceGeometries = new Set<THREE.BufferGeometry>();
    const keptInstancedGeometries = new Set<THREE.BufferGeometry>();
    const globalBoardBox = new THREE.Box3();
    const substrateBox = new THREE.Box3();
    const fr4SubstrateBox = new THREE.Box3();
    const boardCoreBox = new THREE.Box3();
    const refNodeOrigins = new Map<string, THREE.Vector3>();
    const allEntries: MeshEntry[] = [];

    let originalDrawCalls = 0;
    let totalTriangles = 0;

    root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
        const geo = obj.geometry as THREE.BufferGeometry;
        if (!geo.getAttribute('position')) return;

        const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (!rawMat) return;
        const mat = optimizePcbMaterial(rawMat);

        if (!geo.boundingBox) geo.computeBoundingBox();
        const worldCenter = new THREE.Vector3();
        const worldBox = geo.boundingBox
            ? geo.boundingBox.clone().applyMatrix4(obj.matrixWorld)
            : new THREE.Box3().setFromCenterAndSize(
                  new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld),
                  new THREE.Vector3(0.001, 0.001, 0.001)
              );

        worldBox.getCenter(worldCenter);
        globalBoardBox.union(worldBox);

        const meshName = obj.name || obj.parent?.name || '';
        const baseMeshName = meshName.trim().replace(/_\d+$/, '');
        const isCompSilk = /_silk(screen)?$/i.test(baseMeshName);
        const refName = findComponentRefName(obj, root, knownRefsUpper);
        if (refName && !isCompSilk) {
            const existing = componentBoxes.get(refName);
            if (existing) {
                existing.union(worldBox);
            } else {
                componentBoxes.set(refName, worldBox.clone());
            }
            if (!refNodeOrigins.has(refName)) {
                const nodePos = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
                if (Math.hypot(nodePos.x, nodePos.z) > 1e-6) {
                    refNodeOrigins.set(refName, nodePos);
                }
            }
        } else {
            substrateBox.union(worldBox);
            if (!refName && !isCompSilk && /(?:^|_)(pcb|board|substrate|fr4|soldermask|mask|f_mask|b_mask)$/i.test(baseMeshName)) {
                boardCoreBox.union(worldBox);
            }
        }

        const tris = countTriangles(geo);
        originalDrawCalls++;
        totalTriangles += tris;
        allSourceGeometries.add(geo);

        const entry: MeshEntry = {
            geo,
            mat,
            matrixWorld: obj.matrixWorld.clone(),
            worldCenter,
            worldBox,
            triangles: tris,
            refName,
            meshName: obj.name || obj.parent?.name || '',
        };
        allEntries.push(entry);

        const instKey = `${geo.uuid}|${materialSignature(mat)}`;
        let instGroup = instanceGroups.get(instKey);
        if (!instGroup) {
            instGroup = { geo, mat, entries: [] };
            instanceGroups.set(instKey, instGroup);
        }
        instGroup.entries.push(entry);
    });

    if (!fr4SubstrateBox.isEmpty()) {
        substrateBox.copy(fr4SubstrateBox);
    }
    if (substrateBox.isEmpty()) {
        substrateBox.copy(globalBoardBox);
    }
    if (substrateBox.isEmpty()) {
        substrateBox.set(
            new THREE.Vector3(-0.04, -0.0008, -0.03),
            new THREE.Vector3(0.04, 0.0008, 0.03)
        );
    }
    const rawMidY = (substrateBox.min.y + substrateBox.max.y) * 0.5;
    const substrateMidY = Number.isFinite(rawMidY) ? rawMidY : 0;
    const rawThickness = substrateBox.max.y - substrateBox.min.y;
    const substrateThickness = Number.isFinite(rawThickness) && rawThickness > 0 ? Math.max(rawThickness, 0.0016) : 0.0016;

    let resolvedScaleX = 0.001;
    let resolvedScaleZ = 0.001;
    let resolvedOffsetX = 0;
    let resolvedOffsetZ = 0;
    let hasExactBoardTransform = false;

    const outlineBox = !boardCoreBox.isEmpty() ? boardCoreBox : substrateBox;
    const bb = options.pcbBoardBounds;
    if (
        bb &&
        Number.isFinite(bb.min_x) &&
        Number.isFinite(bb.max_x) &&
        Number.isFinite(bb.min_y) &&
        Number.isFinite(bb.max_y) &&
        bb.max_x - bb.min_x > 0.5 &&
        bb.max_y - bb.min_y > 0.5 &&
        !outlineBox.isEmpty()
    ) {
        const spanMmX = bb.max_x - bb.min_x;
        const spanMmY = bb.max_y - bb.min_y;
        const span3dX = Math.max(outlineBox.max.x - outlineBox.min.x, 1e-6);
        const span3dZ = Math.max(outlineBox.max.z - outlineBox.min.z, 1e-6);
        const rawSx = span3dX / spanMmX;
        const rawSz = span3dZ / spanMmY;
        let isoScale = (rawSx + rawSz) * 0.5;
        if (Math.abs(rawSx - 0.001) < 0.00008 && Math.abs(rawSz - 0.001) < 0.00008) {
            isoScale = 0.001;
        } else if (Math.abs(rawSx - 1.0) < 0.08 && Math.abs(rawSz - 1.0) < 0.08) {
            isoScale = 1.0;
        }
        resolvedScaleX = isoScale;
        resolvedScaleZ = isoScale;
        const outlineCx = (outlineBox.min.x + outlineBox.max.x) * 0.5;
        const outlineCz = (outlineBox.min.z + outlineBox.max.z) * 0.5;
        const mmCx = (bb.min_x + bb.max_x) * 0.5;
        const mmCy = (bb.min_y + bb.max_y) * 0.5;
        resolvedOffsetX = outlineCx - mmCx * resolvedScaleX;
        resolvedOffsetZ = outlineCz - mmCy * resolvedScaleZ;
        if (Math.abs(resolvedOffsetX) < 0.00002) resolvedOffsetX = 0;
        if (Math.abs(resolvedOffsetZ) < 0.00002) resolvedOffsetZ = 0;
        hasExactBoardTransform = true;
    } else {
        const rawOffX = (outlineBox.min.x + outlineBox.max.x) * 0.5;
        const rawOffZ = (outlineBox.min.z + outlineBox.max.z) * 0.5;
        resolvedOffsetX = Number.isFinite(rawOffX) ? rawOffX : 0;
        resolvedOffsetZ = Number.isFinite(rawOffZ) ? rawOffZ : 0;
    }

    // Fallback spatial matching for footprints in `.kicad_pcb` whose 3D GLTF nodes lacked reference names
    if (pcbFootprints.length > 0 && !globalBoardBox.isEmpty()) {
        // Compute 2D footprint bounds in KiCad mm space
        let fpMinX = Infinity, fpMaxX = -Infinity, fpMinY = Infinity, fpMaxY = -Infinity;
        for (const fp of pcbFootprints) {
            fpMinX = Math.min(fpMinX, fp.x - fp.width * 0.5);
            fpMaxX = Math.max(fpMaxX, fp.x + fp.width * 0.5);
            fpMinY = Math.min(fpMinY, fp.y - fp.height * 0.5);
            fpMaxY = Math.max(fpMaxY, fp.y + fp.height * 0.5);
        }

        let scaleX = resolvedScaleX;
        let scaleZ = resolvedScaleZ;
        let offsetX = resolvedOffsetX;
        let offsetZ = resolvedOffsetZ;

        if (!hasExactBoardTransform) {
            const matchedPairs: Array<{ fp: PcbFootprintMeta; center3d: THREE.Vector3 }> = [];
            for (const [ref, box3d] of componentBoxes) {
                const fp = footprintMap.get(ref);
                if (fp) {
                    const nodeOrigin = refNodeOrigins.get(ref);
                    matchedPairs.push({ fp, center3d: nodeOrigin ? nodeOrigin.clone() : box3d.getCenter(new THREE.Vector3()) });
                }
            }

            if (matchedPairs.length >= 2) {
                // Use median pairwise slopes so one asymmetric connector 3D body cannot skew board scale
                const sxSamples: number[] = [];
                const szSamples: number[] = [];
                for (let i = 0; i < matchedPairs.length; i++) {
                    for (let j = i + 1; j < matchedPairs.length; j++) {
                        const p1 = matchedPairs[i]!;
                        const p2 = matchedPairs[j]!;
                        const dx = p2.fp.x - p1.fp.x;
                        const dy = p2.fp.y - p1.fp.y;
                        if (Math.abs(dx) > 3.0) {
                            sxSamples.push((p2.center3d.x - p1.center3d.x) / dx);
                        }
                        if (Math.abs(dy) > 3.0) {
                            szSamples.push((p2.center3d.z - p1.center3d.z) / dy);
                        }
                    }
                }
                sxSamples.sort((a, b) => a - b);
                szSamples.sort((a, b) => a - b);
                scaleX = sxSamples.length > 0 ? sxSamples[Math.floor(sxSamples.length * 0.5)]! : 0.001;
                scaleZ = szSamples.length > 0 ? szSamples[Math.floor(szSamples.length * 0.5)]! : 0.001;
                if (Math.abs(scaleX) < 1e-5) scaleX = Math.abs(scaleZ) > 1e-5 ? Math.abs(scaleZ) : 0.001;
                if (Math.abs(scaleZ) < 1e-5) scaleZ = Math.abs(scaleX);
                const isoMag = (Math.abs(scaleX) + Math.abs(scaleZ)) * 0.5;
                if (Math.abs(isoMag - 0.001) < 0.0001) {
                    scaleX = Math.sign(scaleX || 1) * 0.001;
                    scaleZ = Math.sign(scaleZ || 1) * 0.001;
                } else if (Math.abs(isoMag - 1.0) < 0.08) {
                    scaleX = Math.sign(scaleX || 1) * 1.0;
                    scaleZ = Math.sign(scaleZ || 1) * 1.0;
                }
                const oxList = matchedPairs.map((p) => p.center3d.x - p.fp.x * scaleX).sort((a, b) => a - b);
                const ozList = matchedPairs.map((p) => p.center3d.z - p.fp.y * scaleZ).sort((a, b) => a - b);
                const midIdx = Math.floor(matchedPairs.length * 0.5);
                offsetX = oxList[midIdx] ?? 0;
                offsetZ = ozList[midIdx] ?? 0;
                if (Math.abs(offsetX) < 0.00002) offsetX = 0;
                if (Math.abs(offsetZ) < 0.00002) offsetZ = 0;
            } else {
                const span3dX = Math.max(outlineBox.max.x - outlineBox.min.x, 1e-4);
                const spanFpX = Math.max(fpMaxX - fpMinX, 1);
                const approxScale = span3dX / spanFpX > 0.05 ? 1.0 : 0.001;
                scaleX = approxScale;
                scaleZ = approxScale;
                const center3dX = (outlineBox.min.x + outlineBox.max.x) * 0.5;
                const center3dZ = (outlineBox.min.z + outlineBox.max.z) * 0.5;
                const centerFpX = (fpMinX + fpMaxX) * 0.5;
                const centerFpY = (fpMinY + fpMaxY) * 0.5;
                offsetX = center3dX - centerFpX * scaleX;
                offsetZ = center3dZ - centerFpY * scaleZ;
            }

            resolvedScaleX = scaleX;
            resolvedScaleZ = scaleZ;
            resolvedOffsetX = offsetX;
            resolvedOffsetZ = offsetZ;
        }
        const absScale = Math.max(Math.abs(scaleX), Math.abs(scaleZ), 1e-4);

        for (const fp of pcbFootprints) {
            const refKey = fp.reference.trim().toUpperCase();
            componentSides.set(refKey, fp.side === 'bottom' ? 'bottom' : 'top');
            if (componentBoxes.has(refKey)) continue;

            const wx = fp.x * scaleX + offsetX;
            const wz = fp.y * scaleZ + offsetZ;
            const halfW = Math.max(fp.width * absScale * 0.6, absScale * 1.1);
            const halfH = Math.max(fp.height * absScale * 0.6, absScale * 1.1);
            const isBottom = fp.side === 'bottom';

            const candidateBox = new THREE.Box3();
            for (const entry of allEntries) {
                // Skip full-board substrate/copper layers
                const entrySpanX = entry.worldBox.max.x - entry.worldBox.min.x;
                const entrySpanZ = entry.worldBox.max.z - entry.worldBox.min.z;
                if (
                    (entrySpanX > (substrateBox.max.x - substrateBox.min.x) * 0.65 &&
                        entrySpanZ > (substrateBox.max.z - substrateBox.min.z) * 0.65) ||
                    entrySpanX > halfW * 2.6 ||
                    entrySpanZ > halfH * 2.6
                ) {
                    continue;
                }
                const onRightSide = isBottom
                    ? entry.worldCenter.y <= substrateMidY + substrateThickness * 0.15
                    : entry.worldCenter.y >= substrateMidY - substrateThickness * 0.15;
                if (!onRightSide) continue;

                if (
                    Math.abs(entry.worldCenter.x - wx) <= halfW &&
                    Math.abs(entry.worldCenter.z - wz) <= halfH
                ) {
                    candidateBox.union(entry.worldBox);
                    if (!entry.refName) {
                        entry.refName = refKey;
                    }
                }
            }

            if (candidateBox.isEmpty()) {
                const surfaceY = isBottom
                    ? substrateMidY - substrateThickness * 0.55
                    : substrateMidY + substrateThickness * 0.55;
                candidateBox.setFromCenterAndSize(
                    new THREE.Vector3(wx, surfaceY, wz),
                    new THREE.Vector3(halfW * 1.6, Math.max(substrateThickness * 0.45, absScale * 0.8), halfH * 1.6)
                );
            }
            componentBoxes.set(refKey, candidateBox);
        }
    }

    // Populate per-component transformed geometry lists and determine Top/Bottom side for every component
    for (const entry of allEntries) {
        if (!entry.refName || /_silk(screen)?$/i.test(entry.meshName.replace(/_\d+$/, ''))) continue;
        const refKey = entry.refName.toUpperCase();
        const compGeo = cloneAndTransformGeometryFast(entry.geo, entry.matrixWorld, false, false);
        let list = componentGeoLists.get(refKey);
        if (!list) {
            list = [];
            componentGeoLists.set(refKey, list);
        }
        list.push(compGeo);
    }

    for (const [refKey, box] of componentBoxes) {
        if (!componentSides.has(refKey)) {
            const center = box.getCenter(new THREE.Vector3());
            componentSides.set(refKey, center.y < substrateMidY ? 'bottom' : 'top');
        }
    }

    const componentHighlightGeometries = new Map<string, THREE.BufferGeometry>();
    for (const [refKey, geos] of componentGeoLists) {
        if (geos.length === 0) continue;
        if (geos.length === 1) {
            const single = geos[0]!;
            if (!single.getAttribute('normal')) single.computeVertexNormals();
            single.computeBoundingBox();
            single.computeBoundingSphere();
            componentHighlightGeometries.set(refKey, single);
        } else {
            // Normalize indexed vs non-indexed so mergeGeometries always succeeds across mixed sub-meshes
            const normalized = geos.map((g) => (g.index ? g.toNonIndexed() : g));
            for (let i = 0; i < geos.length; i++) {
                if (normalized[i] !== geos[i]) geos[i]!.dispose();
            }
            const merged = mergeGeometries(normalized, false);
            for (const g of normalized) g.dispose();
            if (merged) {
                if (!merged.getAttribute('normal')) merged.computeVertexNormals();
                merged.computeBoundingBox();
                merged.computeBoundingSphere();
                componentHighlightGeometries.set(refKey, merged);
            }
        }
    }

    interface MergeBucket {
        material: THREE.Material;
        pcbRole: 'part' | 'substrate' | 'copper';
        surfaceLayer: PcbSurfaceLayer;
        isCopperTrace: boolean;
        items: { geo: THREE.BufferGeometry; center: THREE.Vector3; triangles: number }[];
        totalTriangles: number;
    }

    const boardSpanX = Math.max(substrateBox.max.x - substrateBox.min.x, 1e-4);
    const boardSpanZ = Math.max(substrateBox.max.z - substrateBox.min.z, 1e-4);

    const isSilkscreenMeshName = (meshName: string): boolean =>
        /_silk(screen)?$/i.test((meshName || '').replace(/_\d+$/, ''));

    const classifyEntryRole = (entry: MeshEntry): 'part' | 'substrate' | 'copper' => {
        if (isSilkscreenMeshName(entry.meshName)) return 'substrate';
        if (entry.refName) return 'part';
        const spanX = entry.worldBox.max.x - entry.worldBox.min.x;
        const spanZ = entry.worldBox.max.z - entry.worldBox.min.z;
        const spansBoard = spanX > boardSpanX * 0.55 && spanZ > boardSpanZ * 0.55;
        const protrudesFromBoard =
            entry.worldBox.max.y > substrateBox.max.y + substrateThickness * 0.25 ||
            entry.worldBox.min.y < substrateBox.min.y - substrateThickness * 0.25;
        // Any non-board-spanning 3D body protruding above Top or below Bottom is a solid component part
        if (!spansBoard && protrudesFromBoard) {
            return 'part';
        }
        const anyMat = entry.mat as any;
        const metalness = Number(anyMat.metalness ?? 0);
        if (metalness >= 0.45) return 'copper';
        const col: THREE.Color | undefined = anyMat.color;
        if (col) {
            // Copper / gold / silver pads, vias, and traces
            const isWarmCopperGold = col.r > 0.45 && col.r > col.b * 1.3 && col.g > col.b * 1.05;
            if (isWarmCopperGold) return 'copper';
        }
        // Board-spanning FR4 / solder mask / silkscreen non-metallic layers
        if (spansBoard) {
            return 'substrate';
        }
        // Non-metallic surface silkscreen / mask patches also turn transparent in mesh mode
        if (metalness < 0.25) {
            return 'substrate';
        }
        return 'copper';
    };

    const stampMeshRoleAndBaseMaterial = (
        mesh: THREE.Mesh,
        pcbRole: 'part' | 'substrate' | 'copper',
        surfaceLayer: PcbSurfaceLayer = pcbRole === 'part' ? 'part' : pcbRole === 'copper' ? 'inner-copper' : 'fr4-core',
        isCopperTrace = false
    ) => {
        const origMat = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
        // Clone material per batched mesh so Transparent / Dim Others mutations never cross-contaminate buckets
        const mat = origMat.clone();
        const anyMat = mat as any;
        mesh.material = mat;
        applySurfaceLayerMaterialTuning(mesh, surfaceLayer, isCopperTrace);
        mesh.userData = {
            ...mesh.userData,
            pcbRole,
            baseColorHex: anyMat.color?.getHex?.() ?? 0xffffff,
            baseEmissiveHex: anyMat.emissive?.getHex?.() ?? 0x000000,
            baseEmissiveIntensity: Number(anyMat.emissiveIntensity ?? 1),
            baseOpacity: Number(mat.opacity ?? 1),
            baseTransparent: Boolean(mat.transparent),
            baseDepthWrite: Boolean(mat.depthWrite),
            baseWireframe: Boolean(anyMat.wireframe),
        };
    };

    const mergeBuckets = new Map<string, MergeBucket>();
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.updateMatrix();
    let batchedDrawCalls = 0;
    const dynamicRefs = options?.dynamicRefs;
    const dynamicPartGroups = new Map<string, { group: THREE.Group; center: THREE.Vector3; side: "top" | "bottom" }>();
    const dynamicPartBuckets = new Map<string, Map<string, { mat: THREE.Material; isSilk: boolean; geos: THREE.BufferGeometry[] }>>();
    const dynamicPartsRoot = new THREE.Group();
    dynamicPartsRoot.name = '__arc_dynamic_parts_root__';
    dynamicPartsRoot.visible = false;
    group.add(dynamicPartsRoot);
    const staticPartsRoot = new THREE.Group();
    staticPartsRoot.name = '__arc_static_parts_batch__';
    staticPartsRoot.visible = true;
    group.add(staticPartsRoot);
    const staticPartBuckets = new Map<string, { mat: THREE.Material; isSilk: boolean; geos: THREE.BufferGeometry[] }>();

    const addDynamicEntry = (entry: MeshEntry, mat: THREE.Material) => {
        const refKey = entry.refName?.toUpperCase();
        if (!refKey) return false;
        let dyn = dynamicPartGroups.get(refKey);
        if (!dyn) {
            const box = componentBoxes.get(refKey);
            const center = box ? box.getCenter(new THREE.Vector3()) : entry.worldCenter.clone();
            const partGroup = new THREE.Group();
            partGroup.position.copy(center);
            partGroup.matrixAutoUpdate = false;
            partGroup.userData = { refName: refKey, pcbRole: "part" };
            dynamicPartsRoot.add(partGroup);
            dyn = { group: partGroup, center, side: componentSides.get(refKey) || "top" };
            dynamicPartGroups.set(refKey, dyn);
        }
        const keepUvs = hasMaterialTextures(mat);
        const keepColors = Boolean(mat.vertexColors);
        const transformed = cloneAndTransformGeometryFast(entry.geo, entry.matrixWorld, keepUvs, keepColors);
        const isSilk = isSilkscreenMeshName(entry.meshName);
        if (isSilk) {
            applyPcbSurfaceStackupRelief(
                transformed,
                dyn.side === "bottom" ? "bottom-silk" : "top-silk",
                substrateThickness,
                substrateMidY
            );
        }
        transformed.translate(-dyn.center.x, -dyn.center.y, -dyn.center.z);
        const hasNorm = Boolean(transformed.getAttribute("normal"));
        const hasUv = Boolean(transformed.getAttribute("uv"));
        const hasCol = Boolean(transformed.getAttribute("color"));
        const indexedKey = transformed.index ? "I" : "N";
        const bKey = `silk:${isSilk ? 1 : 0}|${materialSignature(mat)}|n:${hasNorm ? 1 : 0}|u:${hasUv ? 1 : 0}|c:${hasCol ? 1 : 0}|${indexedKey}`;
        let refBuckets = dynamicPartBuckets.get(refKey);
        if (!refBuckets) {
            refBuckets = new Map();
            dynamicPartBuckets.set(refKey, refBuckets);
        }
        let matBucket = refBuckets.get(bKey);
        if (!matBucket) {
            matBucket = { mat, isSilk, geos: [] };
            refBuckets.set(bKey, matBucket);
        }
        matBucket.geos.push(transformed);
        return true;
    };

    for (const instGroup of instanceGroups.values()) {
        const { geo, mat } = instGroup;
        const entries = dynamicRefs && dynamicRefs.size > 0
            ? instGroup.entries.filter((entry) => {
                  if (entry.refName && dynamicRefs.has(entry.refName.toUpperCase())) {
                      return !addDynamicEntry(entry, mat);
                  }
                  return true;
              })
            : instGroup.entries;
        const count = entries.length;
        if (count === 0) continue;
        const singleTris = entries[0]?.triangles ?? 0;

        // Use hardware InstancedMesh when an identical component sub-mesh (with >= 36 triangles)
        // is repeated >= 6 times (e.g. SMD passives, IC leads, connector pins, BGA balls).
        const firstMeshNameForInst = entries[0]?.meshName || '';
        const isBoardSheet = /_(solder)?mask|_silk(screen)?|_pcb$/i.test(firstMeshNameForInst.replace(/_\d+$/, ''));
        if (!isBoardSheet && count >= 6 && singleTris >= 36 && matrixHasPositiveDeterminant(entries[0]!.matrixWorld)) {
            keptInstancedGeometries.add(geo);
            if (!geo.boundingSphere) geo.computeBoundingSphere();

            const instMesh = new THREE.InstancedMesh(geo, mat, count);
            instMesh.matrixAutoUpdate = false;
            (instMesh as any).matrixWorldAutoUpdate = false;

            const instBox = new THREE.Box3();
            const localBox = geo.boundingBox || new THREE.Box3().setFromBufferAttribute(geo.getAttribute('position') as THREE.BufferAttribute);

            let partCount = 0;
            for (let i = 0; i < count; i++) {
                const m = entries[i]!.matrixWorld;
                if (entries[i]!.refName) partCount++;
                instMesh.setMatrixAt(i, m);
                instBox.union(localBox.clone().applyMatrix4(m));
            }
            instMesh.instanceMatrix.needsUpdate = true;
            instMesh.boundingBox = instBox;
            instMesh.boundingSphere = instBox.getBoundingSphere(new THREE.Sphere());
            instMesh.frustumCulled = true;

            const role: 'part' | 'substrate' | 'copper' =
                partCount >= count * 0.5 ? 'part' : classifyEntryRole(entries[0]!);
            const firstMeshName = entries[0]?.meshName || '';
            const instSurfaceLayer = classifyPcbSurfaceLayer({
                pcbRole: role,
                meshName: firstMeshName,
                worldBox: instBox,
                material: mat,
                substrateBox,
                substrateThickness,
                boardSpanX,
                boardSpanZ,
            });
            const instCopperTrace = role === 'copper' && isCopperTraceMeshName(firstMeshName);
            stampMeshRoleAndBaseMaterial(instMesh, role, instSurfaceLayer, instCopperTrace);

            group.add(instMesh);
            batchedDrawCalls++;
            continue;
        }

        // Otherwise transform and place into static material merge bucket
        const keepUvs = hasMaterialTextures(mat);
        const keepColors = Boolean(mat.vertexColors);

        for (const entry of entries) {
            const pcbRole = classifyEntryRole(entry);
            const surfaceLayer = classifyPcbSurfaceLayer({
                pcbRole,
                meshName: entry.meshName,
                worldBox: entry.worldBox,
                material: mat,
                substrateBox,
                substrateThickness,
                boardSpanX,
                boardSpanZ,
            });
            const isCopperTrace = pcbRole === 'copper' && isCopperTraceMeshName(entry.meshName);
            const transformed = cloneAndTransformGeometryFast(entry.geo, entry.matrixWorld, keepUvs, keepColors);
            applyPcbSurfaceStackupRelief(transformed, surfaceLayer, substrateThickness, substrateMidY);
            const hasNorm = Boolean(transformed.getAttribute('normal'));
            const hasUv = Boolean(transformed.getAttribute('uv'));
            const hasCol = Boolean(transformed.getAttribute('color'));
            const indexedKey = transformed.index ? 'I' : 'N';
            const bucketKey = `${pcbRole}|${surfaceLayer}|${isCopperTrace ? 1 : 0}|${materialSignature(mat)}|n:${hasNorm ? 1 : 0}|u:${hasUv ? 1 : 0}|c:${hasCol ? 1 : 0}|${indexedKey}`;

            let bucket = mergeBuckets.get(bucketKey);
            if (!bucket) {
                bucket = { material: mat, pcbRole, surfaceLayer, isCopperTrace, items: [], totalTriangles: 0 };
                mergeBuckets.set(bucketKey, bucket);
            }
            bucket.items.push({
                geo: transformed,
                center: entry.worldCenter,
                triangles: entry.triangles,
            });
            bucket.totalTriangles += entry.triangles;
        }
    }

    // Finalize merged meshes per material inside each dynamic component group AND build a single
    // merged static parts fast-path (~6-10 draw calls instead of 400+ when viewing/orbiting).
    for (const [refKey, refBuckets] of dynamicPartBuckets) {
        const dyn = dynamicPartGroups.get(refKey);
        if (!dyn) continue;
        for (const { mat, isSilk, geos } of refBuckets.values()) {
            if (geos.length === 0) continue;
            let finalGeo: THREE.BufferGeometry | null = null;
            if (geos.length === 1) {
                finalGeo = geos[0]!;
            } else {
                const normalized = geos.map((g) => (g.index ? g.toNonIndexed() : g));
                for (let i = 0; i < geos.length; i++) {
                    if (normalized[i] !== geos[i]) geos[i]!.dispose();
                }
                finalGeo = mergeGeometries(normalized, false);
                for (const g of normalized) g.dispose();
            }
            if (finalGeo) {
                if (!finalGeo.getAttribute("normal")) finalGeo.computeVertexNormals();
                finalGeo.computeBoundingBox();
                finalGeo.computeBoundingSphere();
                const mesh = new THREE.Mesh(finalGeo, mat);
                mesh.matrixAutoUpdate = false;
                mesh.updateMatrix();
                if (isSilk) {
                    stampMeshRoleAndBaseMaterial(mesh, "substrate", "silkscreen", false);
                    mesh.userData.refName = refKey;
                    mesh.userData.isPartSilk = true;
                } else {
                    stampMeshRoleAndBaseMaterial(mesh, "part");
                    mesh.userData.refName = refKey;
                }
                dyn.group.add(mesh);
                // Also accumulate world-space copy into the static merged fast-path bucket
                const staticGeo = finalGeo.clone();
                staticGeo.translate(dyn.center.x, dyn.center.y, dyn.center.z);
                const staticKey = `${isSilk ? 1 : 0}|${materialSignature(mat)}|n:${staticGeo.getAttribute('normal') ? 1 : 0}|u:${staticGeo.getAttribute('uv') ? 1 : 0}|c:${staticGeo.getAttribute('color') ? 1 : 0}|${staticGeo.index ? 'I' : 'N'}`;
                let sBucket = staticPartBuckets.get(staticKey);
                if (!sBucket) {
                    sBucket = { mat, isSilk, geos: [] };
                    staticPartBuckets.set(staticKey, sBucket);
                }
                sBucket.geos.push(staticGeo);
            }
        }
        dyn.group.updateMatrix();
        dyn.group.updateMatrixWorld(true);
    }
    for (const { mat, isSilk, geos } of staticPartBuckets.values()) {
        if (geos.length === 0) continue;
        let mergedStatic: THREE.BufferGeometry | null = null;
        if (geos.length === 1) {
            mergedStatic = geos[0]!;
        } else {
            const normalized = geos.map((g) => (g.index ? g.toNonIndexed() : g));
            for (let i = 0; i < geos.length; i++) {
                if (normalized[i] !== geos[i]) geos[i]!.dispose();
            }
            mergedStatic = mergeGeometries(normalized, false);
            for (const g of normalized) g.dispose();
        }
        if (mergedStatic) {
            if (!mergedStatic.getAttribute("normal")) mergedStatic.computeVertexNormals();
            mergedStatic.computeBoundingBox();
            mergedStatic.computeBoundingSphere();
            const mesh = new THREE.Mesh(mergedStatic, mat);
            mesh.matrixAutoUpdate = false;
            (mesh as any).matrixWorldAutoUpdate = false;
            mesh.updateMatrix();
            if (isSilk) {
                stampMeshRoleAndBaseMaterial(mesh, "substrate", "silkscreen", false);
                mesh.userData.isPartSilk = true;
            } else {
                stampMeshRoleAndBaseMaterial(mesh, "part");
            }
            staticPartsRoot.add(mesh);
            batchedDrawCalls++;
        }
    }
    if (staticPartsRoot.children.length === 0) {
        dynamicPartsRoot.visible = true;
        staticPartsRoot.visible = false;
    }

    // Dispose original un-instanced geometries now that their transformed buffers are extracted
    for (const srcGeo of allSourceGeometries) {
        if (!keptInstancedGeometries.has(srcGeo)) {
            srcGeo.dispose();
        }
    }

    const boardCenter = globalBoardBox.isEmpty()
        ? new THREE.Vector3()
        : globalBoardBox.getCenter(new THREE.Vector3());

    const addMergedChunk = (
        geos: THREE.BufferGeometry[],
        mat: THREE.Material,
        pcbRole: 'part' | 'substrate' | 'copper',
        surfaceLayer: PcbSurfaceLayer,
        isCopperTrace: boolean
    ) => {
        if (geos.length === 0) return;
        if (geos.length === 1) {
            const single = geos[0]!;
            if (!single.getAttribute('normal')) single.computeVertexNormals();
            single.computeBoundingBox();
            single.computeBoundingSphere();
            const mesh = new THREE.Mesh(single, mat);
            mesh.matrixAutoUpdate = false;
            (mesh as any).matrixWorldAutoUpdate = false;
            mesh.updateMatrix();
            stampMeshRoleAndBaseMaterial(mesh, pcbRole, surfaceLayer, isCopperTrace);
            group.add(mesh);
            batchedDrawCalls++;
            return;
        }

        const merged = mergeGeometries(geos, false);
        if (merged) {
            for (const g of geos) g.dispose();
            if (!merged.getAttribute('normal')) merged.computeVertexNormals();
            merged.computeBoundingBox();
            merged.computeBoundingSphere();
            const mesh = new THREE.Mesh(merged, mat);
            mesh.matrixAutoUpdate = false;
            (mesh as any).matrixWorldAutoUpdate = false;
            mesh.updateMatrix();
            stampMeshRoleAndBaseMaterial(mesh, pcbRole, surfaceLayer, isCopperTrace);
            group.add(mesh);
            batchedDrawCalls++;
        } else {
            for (const g of geos) {
                if (!g.getAttribute('normal')) g.computeVertexNormals();
                g.computeBoundingBox();
                g.computeBoundingSphere();
                const mesh = new THREE.Mesh(g, mat);
                mesh.matrixAutoUpdate = false;
                (mesh as any).matrixWorldAutoUpdate = false;
                mesh.updateMatrix();
                stampMeshRoleAndBaseMaterial(mesh, pcbRole, surfaceLayer, isCopperTrace);
                group.add(mesh);
                batchedDrawCalls++;
            }
        }
    };

    for (const bucket of mergeBuckets.values()) {
        if (
            bucket.isCopperTrace &&
            (bucket.surfaceLayer === 'outer-copper-top' || bucket.surfaceLayer === 'outer-copper-bottom')
        ) {
            widenOuterCopperTraceGeometries(
                bucket.items.map((it) => it.geo),
                bucket.surfaceLayer,
                substrateThickness
            );
        }
        // If a material bucket has > 25,000 triangles across >= 8 meshes, split into 4 spatial quadrants
        // so hardware frustum culling skips off-screen quadrants when zoomed in.
        if (bucket.totalTriangles > 25_000 && bucket.items.length >= 8) {
            const quadrants: [THREE.BufferGeometry[], THREE.BufferGeometry[], THREE.BufferGeometry[], THREE.BufferGeometry[]] = [
                [],
                [],
                [],
                [],
            ];
            for (const item of bucket.items) {
                const qx = item.center.x >= boardCenter.x ? 1 : 0;
                const qz = item.center.z >= boardCenter.z ? 2 : 0;
                quadrants[qx + qz]!.push(item.geo);
            }
            for (const qGeos of quadrants) {
                addMergedChunk(qGeos, bucket.material, bucket.pcbRole, bucket.surfaceLayer, bucket.isCopperTrace);
            }
        } else {
            addMergedChunk(
                bucket.items.map((it) => it.geo),
                bucket.material,
                bucket.pcbRole,
                bucket.surfaceLayer,
                bucket.isCopperTrace
            );
        }
    }

    return {
        group,
        originalDrawCalls,
        batchedDrawCalls,
        totalTriangles: Math.round(totalTriangles),
        componentBoxes,
        componentHighlightGeometries,
        componentSides,
        substrateBox,
        boardToWorld: {
            scaleX: resolvedScaleX,
            scaleZ: resolvedScaleZ,
            offsetX: resolvedOffsetX,
            offsetZ: resolvedOffsetZ,
            topY: substrateBox.max.y,
            bottomY: substrateBox.min.y,
            substrateMidY,
        },
        dynamicPartGroups,
    };
}

function matrixHasPositiveDeterminant(m: THREE.Matrix4): boolean {
    return m.determinant() > 0;
}

export function disposeObject3D(root: THREE.Object3D): void {
    const disposedMaterials = new Set<THREE.Material>();
    root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
            obj.geometry?.dispose();
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const mat of mats) {
                if (!mat || disposedMaterials.has(mat)) continue;
                disposedMaterials.add(mat);
                const anyMat = mat as any;
                for (const texKey of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
                    anyMat[texKey]?.dispose?.();
                }
                mat.dispose();
            }
        }
    });
}

