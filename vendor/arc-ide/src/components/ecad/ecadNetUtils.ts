import { EcadNetNode, EcadNetSummary } from '../../stores/ecad/ecadTypes';
import { distanceToSegment, netNamesMatch, normalizeNetName, type SchLabelAnchor, type SchPinPoint, type SchematicWireCluster, type SchematicWireSegment } from './ecadSchTypes';

export interface SchNetOccurrence {
    id: string;
    name: string;
    x: number;
    y: number;
    kind: 'label' | 'pin' | 'wire';
    detail?: string;
}

/**
 * Resolves all physical occurrences / mentions of a net on the current schematic sheet.
 * Prioritizes named net labels (e.g. multiple "BUFFER4" tags placed across gates / passives),
 * falling back to connected symbol pins and wire cluster centers if no text labels exist.
 */
export function resolveNetOccurrencesOnSheet(
    targetNet: string | null | undefined,
    labels: SchLabelAnchor[] | undefined,
    clusters: SchematicWireCluster[] | undefined,
    netPinsMap: Map<string, SchPinPoint[]> | undefined
): SchNetOccurrence[] {
    if (!targetNet) return [];
    const occurrences: SchNetOccurrence[] = [];
    const seenPos = new Set<string>();

    const addOcc = (x: number, y: number, kind: 'label' | 'pin' | 'wire', detail?: string) => {
        const rx = Math.round(x * 100) / 100;
        const ry = Math.round(y * 100) / 100;
        // Group points within ~1.2mm tolerance so co-located pin and label don't duplicate
        const key = `${Math.round(rx / 1.2)},${Math.round(ry / 1.2)}`;
        if (seenPos.has(key)) return;
        seenPos.add(key);
        occurrences.push({
            id: `occ-${occurrences.length + 1}-${key}`,
            name: targetNet,
            x: rx,
            y: ry,
            kind,
            detail,
        });
    };

    // 1. Primary: Net Labels with matching name
    if (labels && labels.length > 0) {
        for (const lb of labels) {
            if (netNamesMatch(lb.name, targetNet)) {
                addOcc(lb.x, lb.y, 'label', lb.kind);
            }
        }
    }

    // 2. If no labels, check connected component pin points
    if (occurrences.length === 0 && netPinsMap) {
        const pins = netPinsMap.get(normalizeNetName(targetNet)) || [];
        for (const pt of pins) {
            addOcc(pt.x, pt.y, 'pin', pt.ref ? `${pt.ref}.${pt.pin}` : undefined);
        }
    }

    // 3. If still empty, split wire clusters into physically connected islands so union-find merged
    // multi-block nets never produce a phantom occurrence in empty whitespace between blocks.
    if (occurrences.length === 0 && clusters && clusters.length > 0) {
        const matched = clusters.filter(
            (c) => netNamesMatch(c.netName, targetNet) || `Net-${c.id}` === targetNet
        );
        for (const cl of matched) {
            const islands = splitWireClusterIslands(cl.segments);
            for (const island of islands) {
                addOcc(island.anchorX, island.anchorY, 'wire', `Net-${cl.id}`);
            }
        }
    }

    // Sort naturally: top-to-bottom, then left-to-right
    occurrences.sort((a, b) => {
        if (Math.abs(a.y - b.y) > 2) return a.y - b.y;
        return a.x - b.x;
    });

    return occurrences;
}

/**
 * Cleanly formats a KiCad net name for display:
 * - Strips all unwanted leading and path slashes (e.g. "/+5V" -> "+5V", "/GND" -> "GND")
 * - For unnamed / auto-generated nets (e.g. "Net-(C1-Pad1)", "/Net-(R1-Pad2)"):
 *   formats as "C1 (pin 1) ➔ R1 (pin 2)"
 * - Keeps standard power/signal rail names crisp and clean
 */
export function formatNetDisplayName(
    net: { name: string; nodes?: EcadNetNode[] } | string | null | undefined,
    fallbackNodes?: EcadNetNode[]
): string {
    if (!net) return '';
    const rawName = typeof net === 'string' ? net : net.name || '';
    const nodes = (typeof net === 'string' ? fallbackNodes : net.nodes || fallbackNodes) || [];

    if (!rawName) return '';

    // Strip leading slashes: "/+5V" -> "+5V", "/GND" -> "GND"
    let clean = rawName.replace(/^\/+/, '').trim();

    // Check if it's an auto-generated KiCad net pattern: "Net-(...)", "Net-(C1-Pad1)", etc.
    const isAutoNet =
        clean.startsWith('Net-(') ||
        clean.includes('Net-(') ||
        clean.startsWith('unconnected-') ||
        clean.includes('/Net-(');

    if (isAutoNet) {
        if (nodes && nodes.length >= 2) {
            const from = `${nodes[0].ref_des} (pin ${nodes[0].pin})`;
            const to = `${nodes[1].ref_des} (pin ${nodes[1].pin})`;
            if (nodes.length === 2) {
                return `${from} ➔ ${to}`;
            }
            return `${from} ➔ ${to} (+${nodes.length - 2})`;
        } else if (nodes && nodes.length === 1) {
            return `${nodes[0].ref_des} (pin ${nodes[0].pin})`;
        }

        // If no node list is available, extract reference and pin from "Net-(REF-PadNUM)"
        const match = clean.match(/Net-\((.+?)-Pad(.+?)\)/i);
        if (match) {
            return `${match[1]} (pin ${match[2]})`;
        }
    }

    // Strip hierarchical sheet path slashes e.g. "Sheet1/SPI_CLK" -> "SPI_CLK"
    if (clean.includes('/')) {
        const parts = clean.split('/');
        clean = parts[parts.length - 1];
    }

    return clean || rawName;
}

/**
 * Returns a full detailed connection description of a net across all nodes.
 * E.g. "C1 (pin 1) ➔ R1 (pin 2) ➔ U1 (pin 4)"
 */
export function formatNetConnectionPath(nodes: EcadNetNode[]): string {
    if (!nodes || nodes.length === 0) return '';
    if (nodes.length === 1) return `${nodes[0].ref_des} (pin ${nodes[0].pin})`;
    return nodes.map((n) => `${n.ref_des} (pin ${n.pin})`).join(' ➔ ');
}

export interface WireIslandBounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    anchorX: number;
    anchorY: number;
    segments: SchematicWireSegment[];
}

/**
 * Splits a wire cluster's segments into physically connected islands (0.15 mm touch tolerance)
 * and picks an anchor point guaranteed to lie ON an actual wire segment inside each island.
 */
export function splitWireClusterIslands(segments: SchematicWireSegment[]): WireIslandBounds[] {
    const n = segments.length;
    if (n === 0) return [];
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => {
        while (parent[x] !== x) {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    };
    const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[ra] = rb;
    };

    const TOL = 0.15;
    for (let i = 0; i < n; i++) {
        const s1 = segments[i];
        for (let j = i + 1; j < n; j++) {
            const s2 = segments[j];
            if (
                distanceToSegment(s1.x1, s1.y1, s2.x1, s2.y1, s2.x2, s2.y2) <= TOL ||
                distanceToSegment(s1.x2, s1.y2, s2.x1, s2.y1, s2.x2, s2.y2) <= TOL ||
                distanceToSegment(s2.x1, s2.y1, s1.x1, s1.y1, s1.x2, s1.y2) <= TOL ||
                distanceToSegment(s2.x2, s2.y2, s1.x1, s1.y1, s1.x2, s1.y2) <= TOL
            ) {
                union(i, j);
            }
        }
    }

    const groups = new Map<number, SchematicWireSegment[]>();
    for (let i = 0; i < n; i++) {
        const r = find(i);
        const arr = groups.get(r);
        if (arr) arr.push(segments[i]);
        else groups.set(r, [segments[i]]);
    }

    const islands: WireIslandBounds[] = [];
    for (const segs of groups.values()) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const s of segs) {
            minX = Math.min(minX, s.x1, s.x2);
            minY = Math.min(minY, s.y1, s.y2);
            maxX = Math.max(maxX, s.x1, s.x2);
            maxY = Math.max(maxY, s.y1, s.y2);
        }
        const midX = (minX + maxX) * 0.5;
        const midY = (minY + maxY) * 0.5;
        // Snap anchor to the midpoint of the segment closest to the island centroid
        let bestSeg = segs[0];
        let bestDist = Infinity;
        for (const s of segs) {
            const d = distanceToSegment(midX, midY, s.x1, s.y1, s.x2, s.y2);
            if (d < bestDist) {
                bestDist = d;
                bestSeg = s;
            }
        }
        islands.push({
            minX,
            minY,
            maxX,
            maxY,
            anchorX: (bestSeg.x1 + bestSeg.x2) * 0.5,
            anchorY: (bestSeg.y1 + bestSeg.y2) * 0.5,
            segments: segs,
        });
    }
    return islands;
}

export interface SchematicNetFocusTarget {
    cx: number;
    cy: number;
    spanX: number;
    spanY: number;
    isPointFocus: boolean;
}

/**
 * Computes a safe camera focus target for external net navigation (NetInspector, PCB cross-probe, AI tools).
 * Never focuses the empty geometric midpoint between two distant occurrences of a union-find merged net
 * (such as global/local labels placed in separate schematic blocks).
 */
export function computeSchematicNetFocusTarget(
    targetNet: string,
    labels: SchLabelAnchor[] | undefined,
    matchedClusters: SchematicWireCluster[],
    netPinsMap: Map<string, SchPinPoint[]> | undefined,
    sheetViewBox: { width: number; height: number }
): SchematicNetFocusTarget | null {
    const occurrences = resolveNetOccurrencesOnSheet(targetNet, labels, matchedClusters, netPinsMap);
    const allSegs = matchedClusters.flatMap((c) => c.segments);
    const islands = splitWireClusterIslands(allSegs);

    // If the entire net is a single physically connected, compact wire run, frame the whole run cleanly.
    if (islands.length === 1 && occurrences.length <= 1) {
        const isl = islands[0];
        const spanX = Math.max(isl.maxX - isl.minX, 10);
        const spanY = Math.max(isl.maxY - isl.minY, 10);
        const isCompact =
            spanX <= Math.max(sheetViewBox.width * 0.28, 60) &&
            spanY <= Math.max(sheetViewBox.height * 0.28, 45);
        if (isCompact) {
            return {
                cx: (isl.minX + isl.maxX) * 0.5,
                cy: (isl.minY + isl.maxY) * 0.5,
                spanX,
                spanY,
                isPointFocus: false,
            };
        }
    }

    // Multi-occurrence or sheet-spanning net (e.g. NRST, GND, VDD, SWDIO): focus directly on the first
    // physical label/pin/wire occurrence so the target itself is dead-center in the viewport.
    if (occurrences.length > 0) {
        const first = occurrences[0];
        return {
            cx: first.x,
            cy: first.y,
            spanX: 16,
            spanY: 16,
            isPointFocus: true,
        };
    }

    if (islands.length > 0) {
        const isl = islands[0];
        return {
            cx: isl.anchorX,
            cy: isl.anchorY,
            spanX: Math.max(isl.maxX - isl.minX, 12),
            spanY: Math.max(isl.maxY - isl.minY, 12),
            isPointFocus: true,
        };
    }

    return null;
}
