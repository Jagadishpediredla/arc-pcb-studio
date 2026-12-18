import * as THREE from 'three';

export interface Pcb3dPickCandidate {
    reference: string;
    distance: number;
    side: 'top' | 'bottom';
    exactMeshHit: boolean;
}

export interface PickComponentAtNdcParams {
    ndcX: number;
    ndcY: number;
    camera: THREE.Camera;
    componentBoxes: ReadonlyMap<string, THREE.Box3>;
    componentGeometries: ReadonlyMap<string, THREE.BufferGeometry>;
    componentSides: ReadonlyMap<string, 'top' | 'bottom'>;
    substrateBox?: THREE.Box3 | null;
    isXray?: boolean;
    showParts?: boolean;
    visibleRefs?: ReadonlySet<string> | null;
}

const _raycaster = new THREE.Raycaster();
const _ndcVec = new THREE.Vector2();
const _boxHitPoint = new THREE.Vector3();
const _subHitPoint = new THREE.Vector3();
const _fallbackBoxSize = new THREE.Vector3();
const _dummyMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
const _dummyMesh = new THREE.Mesh(undefined, _dummyMat);
_dummyMesh.matrixAutoUpdate = false;

/**
 * Picks the frontmost 3D PCB component under normalized device coordinates `(ndcX, ndcY)`.
 *
 * Uses two-phase picking:
 * 1. Broad-phase ray vs. per-component `Box3` intersection (plus substrate occlusion check when opaque).
 * 2. Narrow-phase ray vs. exact merged component `BufferGeometry` triangles so tight/L-shaped/adjacent
 *    components resolve pixel-accurately without selecting empty air inside another part's bounding box.
 */
export function pickPcb3dComponentAtNdc(params: PickComponentAtNdcParams): Pcb3dPickCandidate | null {
    const {
        ndcX,
        ndcY,
        camera,
        componentBoxes,
        componentGeometries,
        componentSides,
        substrateBox,
        isXray = false,
        showParts = true,
        visibleRefs = null,
    } = params;

    if (!showParts || componentBoxes.size === 0) return null;

    _ndcVec.set(ndcX, ndcY);
    camera.updateMatrixWorld();
    _raycaster.setFromCamera(_ndcVec, camera);
    const ray = _raycaster.ray;

    // When the PCB substrate is opaque (not in Transparent Mesh mode), anything behind the board
    // along the camera ray is occluded and cannot be clicked through FR4.
    let substrateOcclusionDist = Infinity;
    if (!isXray && substrateBox && !substrateBox.isEmpty()) {
        if (ray.intersectBox(substrateBox, _subHitPoint)) {
            const d = substrateBox.containsPoint(ray.origin) ? 0 : ray.origin.distanceTo(_subHitPoint);
            substrateBox.getSize(_fallbackBoxSize);
            // Allow surface-mount pads/pins seated slightly into mask/substrate (~45% of board thickness)
            const tol = Math.max(_fallbackBoxSize.y * 0.45, 0.0002);
            substrateOcclusionDist = d + tol;
        }
    }

    const broadHits: Array<{ refKey: string; boxDist: number; box: THREE.Box3 }> = [];
    for (const [refKey, box] of componentBoxes) {
        if (visibleRefs && !visibleRefs.has(refKey.toUpperCase())) continue;
        if (box.isEmpty()) continue;
        if (!ray.intersectBox(box, _boxHitPoint)) continue;
        const boxDist = box.containsPoint(ray.origin) ? 0 : ray.origin.distanceTo(_boxHitPoint);
        if (boxDist > substrateOcclusionDist) continue;
        broadHits.push({ refKey, boxDist, box });
    }

    if (broadHits.length === 0) return null;
    broadHits.sort((a, b) => a.boxDist - b.boxDist);

    const substrateMidY =
        substrateBox && !substrateBox.isEmpty()
            ? (substrateBox.min.y + substrateBox.max.y) * 0.5
            : 0;

    let bestExact: Pcb3dPickCandidate | null = null;
    let bestBoxOnly: Pcb3dPickCandidate | null = null;

    for (const cand of broadHits) {
        // Early exit: all remaining bounding boxes start farther than our closest exact triangle hit
        if (bestExact && cand.boxDist >= bestExact.distance) {
            break;
        }

        const side: 'top' | 'bottom' =
            componentSides.get(cand.refKey) ||
            (((cand.box.min.y + cand.box.max.y) * 0.5) < substrateMidY ? 'bottom' : 'top');

        const geo = componentGeometries.get(cand.refKey);
        if (geo && geo.getAttribute('position')) {
            _dummyMesh.geometry = geo;
            const triHits: THREE.Intersection[] = [];
            _dummyMesh.raycast(_raycaster, triHits);
            if (triHits.length > 0) {
                const dist = triHits[0]!.distance;
                if (dist <= substrateOcclusionDist && (!bestExact || dist < bestExact.distance)) {
                    bestExact = {
                        reference: cand.refKey,
                        distance: dist,
                        side,
                        exactMeshHit: true,
                    };
                }
            }
            continue;
        }

        if (!bestBoxOnly || cand.boxDist < bestBoxOnly.distance) {
            bestBoxOnly = {
                reference: cand.refKey,
                distance: cand.boxDist,
                side,
                exactMeshHit: false,
            };
        }
    }

    _dummyMesh.geometry = undefined as unknown as THREE.BufferGeometry;
    return bestExact || bestBoxOnly;
}

/**
 * Resolves display metadata (`reference`, `value`, `side`) for a 3D component reference key.
 */
function formatShortFootprintName(raw: string | undefined): string {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    const colon = clean.lastIndexOf(':');
    return (colon >= 0 ? clean.slice(colon + 1) : clean).trim();
}

export function resolvePcb3dComponentLabel(
    refKey: string,
    sideFallback: 'top' | 'bottom',
    netlistComponents?: ReadonlyArray<{ reference: string; value: string; footprint?: string }>,
    pcbFootprints?: ReadonlyArray<{ reference: string; value: string; side?: string; footprint?: string }>
): { reference: string; value: string; footprint: string; side: 'top' | 'bottom' } {
    const upper = refKey.trim().toUpperCase();
    const netComp = netlistComponents?.find((c) => c.reference.toUpperCase() === upper);
    const fpMeta = pcbFootprints?.find((f) => f.reference.toUpperCase() === upper);
    return {
        reference: netComp?.reference || fpMeta?.reference || refKey,
        value: netComp?.value || fpMeta?.value || '',
        footprint: formatShortFootprintName(netComp?.footprint || fpMeta?.footprint),
        side: fpMeta?.side === 'bottom' || fpMeta?.side === 'top' ? fpMeta.side : sideFallback,
    };
}
