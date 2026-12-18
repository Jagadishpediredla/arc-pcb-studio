/**
 * autoRepairAndRsi.ts — Candidate-Verified .kicad_sch Auto-Repair Engine
 * & Token-Efficient (<120 token) RSI Diagnostic Digest Formatter.
 * Strictly < 500 lines. Zero mocks.
 */

import {
    coordKey,
    extractSchematicGeometryAndNets,
    findSublists,
    parseSexp,
    serializeSexp,
    SexpList,
    snapToSchematicGrid,
} from './sexpEngine';
import { lintKicadSchematicSExpr, SchematicLintReport } from './kicadSchSExprLinter';
import { UnconnectedPinPolicy } from './blockSizingAndPowerEngine';

export interface AutoRepairCandidateResult {
    accepted: boolean;
    repairedSexpText: string;
    appliedFixes: string[];
    beforeReport: SchematicLintReport;
    afterReport: SchematicLintReport;
    compactDigest: string;
}

/**
 * Formats a compact <120-token diagnostic digest for LLM context efficiency.
 */
export function formatCompactSchematicDigest(report: SchematicLintReport): string {
    return report.compactDigest;
}

/**
 * Runs deterministic S-Expression auto-repair operators on a .kicad_sch text:
 * 1. Snaps off-grid symbol origins, wire endpoints, labels, junctions, and no_connects to 1.27mm grid (SCH_LINT_003).
 * 2. Prunes zero-length and duplicate wire segments (SCH_LINT_005).
 * 3. Inserts missing (junction (at X Y)) tokens at 3-way wire T-intersections (SCH_LINT_013).
 * 4. Attaches (no_connect (at X Y)) on floating unconnected pins when policy is "no_connect" (SCH_LINT_007).
 *
 * Enforces the Candidate Acceptance Gate: accepts repaired output IFF
 * afterReport.errorCount < beforeReport.errorCount (or warningCount decreases with 0 new errors).
 */
export function autoRepairSchematicSExpr(
    sexpText: string,
    opts?: { unconnectedPolicy?: UnconnectedPinPolicy }
): AutoRepairCandidateResult {
    const beforeReport = lintKicadSchematicSExpr(sexpText, opts);
    const ast = parseSexp(sexpText);
    const appliedFixes: string[] = [];

    // 1. Snap symbol origins, labels, junctions, and no_connects to 1.27mm grid
    for (const head of ['symbol', 'label', 'global_label', 'hierarchical_label', 'junction', 'no_connect']) {
        for (const node of findSublists(ast, head)) {
            const atNode = findSublists(node, 'at')[0];
            if (atNode && atNode.length >= 3) {
                const ox = Number(atNode[1] || 0);
                const oy = Number(atNode[2] || 0);
                const sx = snapToSchematicGrid(ox);
                const sy = snapToSchematicGrid(oy);
                if (Math.abs(ox - sx) > 0.01 || Math.abs(oy - sy) > 0.01) {
                    atNode[1] = String(sx);
                    atNode[2] = String(sy);
                    appliedFixes.push(`Snapped ${head} (${ox},${oy})->(${sx},${sy})`);
                }
            }
        }
    }

    // 2. Snap wire endpoints and prune zero-length / duplicate wires
    const seenWires = new Set<string>();
    const filteredAst: SexpList = [ast[0]];
    for (let i = 1; i < ast.length; i++) {
        const item = ast[i];
        if (Array.isArray(item) && item[0] === 'wire') {
            const ptsNode = findSublists(item, 'pts')[0];
            const xys = ptsNode ? findSublists(ptsNode, 'xy') : [];
            if (xys.length >= 2) {
                const x1 = snapToSchematicGrid(Number(xys[0][1] || 0));
                const y1 = snapToSchematicGrid(Number(xys[0][2] || 0));
                const x2 = snapToSchematicGrid(Number(xys[1][1] || 0));
                const y2 = snapToSchematicGrid(Number(xys[1][2] || 0));
                xys[0][1] = String(x1);
                xys[0][2] = String(y1);
                xys[1][1] = String(x2);
                xys[1][2] = String(y2);

                if (Math.abs(x1 - x2) < 0.01 && Math.abs(y1 - y2) < 0.01) {
                    appliedFixes.push(`Pruned zero-length wire at (${x1},${y1})`);
                    continue;
                }
                const kA = `${coordKey(x1, y1)}->${coordKey(x2, y2)}`;
                const kB = `${coordKey(x2, y2)}->${coordKey(x1, y1)}`;
                if (seenWires.has(kA) || seenWires.has(kB)) {
                    appliedFixes.push(`Pruned duplicate wire ${kA}`);
                    continue;
                }
                seenWires.add(kA);
            }
        }
        filteredAst.push(item);
    }

    const intermediateText = serializeSexp(filteredAst);
    const midModel = extractSchematicGeometryAndNets(intermediateText);

    // 3. Insert missing T-junctions at wire interior intersections
    const existingJunctions = new Set(midModel.junctions.map((j) => coordKey(j.x, j.y)));
    for (const w of midModel.wires) {
        for (const [px, py] of [
            [w.x1, w.y1],
            [w.x2, w.y2],
        ] as const) {
            const k = coordKey(px, py);
            if (existingJunctions.has(k)) continue;
            const liesOnInterior = midModel.wires.some((other) => {
                if (other === w) return false;
                const isH = Math.abs(other.y1 - other.y2) < 0.02;
                const isV = Math.abs(other.x1 - other.x2) < 0.02;
                if (isH && Math.abs(py - other.y1) < 0.02 && px > Math.min(other.x1, other.x2) + 0.02 && px < Math.max(other.x1, other.x2) - 0.02) {
                    return true;
                }
                if (isV && Math.abs(px - other.x1) < 0.02 && py > Math.min(other.y1, other.y2) + 0.02 && py < Math.max(other.y1, other.y2) - 0.02) {
                    return true;
                }
                return false;
            });
            if (liesOnInterior) {
                existingJunctions.add(k);
                filteredAst.push([
                    'junction',
                    ['at', String(px), String(py)],
                    ['diameter', '0'],
                    ['color', '0', '0', '0', '0'],
                ]);
                appliedFixes.push(`Inserted missing T-junction at (${px},${py})`);
            }
        }
    }

    // 4. Attach no_connect to floating pins when policy is "no_connect"
    if ((opts?.unconnectedPolicy || 'no_connect') === 'no_connect') {
        const existingNc = new Set(midModel.noConnects.map((nc) => coordKey(nc.x, nc.y)));
        const endpointDeg = new Map<string, number>();
        const bump = (x: number, y: number) => {
            const k = coordKey(x, y);
            endpointDeg.set(k, (endpointDeg.get(k) || 0) + 1);
        };
        for (const s of midModel.symbols) {
            for (const p of s.pins) bump(p.wx, p.wy);
        }
        for (const l of midModel.labels) bump(l.x, l.y);
        for (const w of midModel.wires) {
            bump(w.x1, w.y1);
            bump(w.x2, w.y2);
        }

        for (const sym of midModel.symbols) {
            if (sym.isPowerSymbol) continue;
            for (const p of sym.pins) {
                const pk = coordKey(p.wx, p.wy);
                const root = midModel.pinToNetRoot.get(`${sym.ref}.${p.pinNumber}`);
                const bucket = root ? midModel.nets.get(root) : undefined;
                const connected =
                    (bucket ? bucket.pins.length > 1 || bucket.labels.length > 0 : false) ||
                    (endpointDeg.get(pk) || 0) > 1;
                if (!connected && !existingNc.has(pk)) {
                    existingNc.add(pk);
                    filteredAst.push(['no_connect', ['at', String(p.wx), String(p.wy)]]);
                    appliedFixes.push(`Added no_connect on floating pin ${sym.ref}.${p.pinName} at (${p.wx},${p.wy})`);
                }
            }
        }
    }

    const candidateText = serializeSexp(filteredAst);
    const afterReport = lintKicadSchematicSExpr(candidateText, opts);

    const improved =
        afterReport.errorCount < beforeReport.errorCount ||
        (afterReport.errorCount === beforeReport.errorCount &&
            afterReport.warningCount < beforeReport.warningCount);

    const accepted = appliedFixes.length > 0 && improved;

    return {
        accepted,
        repairedSexpText: accepted ? candidateText : sexpText,
        appliedFixes: accepted ? appliedFixes : [],
        beforeReport,
        afterReport: accepted ? afterReport : beforeReport,
        compactDigest: (accepted ? afterReport : beforeReport).compactDigest,
    };
}
