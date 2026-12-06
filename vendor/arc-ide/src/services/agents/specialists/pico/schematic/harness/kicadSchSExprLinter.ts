/**
 * kicadSchSExprLinter.ts — Deterministic 17-Rule .kicad_sch S-Expression Linter
 * (SCH_LINT_001..017), KiCad 9 Pin-Contention Matrix (ERC-PIN-CONTENTION), and
 * Component Functional Vector Verifier integration.
 * Strictly < 500 lines. Zero mocks.
 */
import {
    coordKey,
    extractSchematicGeometryAndNets,
    isOnSchematicGrid,
    isOnSubGrid25Mil,
    unquote,
} from './sexpEngine';
import { isProgrammableIoOrCommsPin, UnconnectedPinPolicy } from './blockSizingAndPowerEngine';
import {
    isPowerOrGroundNet,
    SchLintViolation,
    SubcircuitVectorAuditResult,
    verifySubcircuitVectors,
} from './subcircuitVectorValidator';
import { runElectricalSafetyAudit } from './electricalSafetyAudit';

export * from './subcircuitVectorValidator';

export interface SchematicLintReport {
    passed: boolean;
    errorCount: number;
    warningCount: number;
    overallScore: number;
    violations: SchLintViolation[];
    subcircuitVectorAudit: SubcircuitVectorAuditResult;
    compactDigest: string;
}

export function lintKicadSchematicSExpr(
    sexpText: string,
    opts?: { unconnectedPolicy?: UnconnectedPinPolicy }
): SchematicLintReport {
    const model = extractSchematicGeometryAndNets(sexpText);
    const violations: SchLintViolation[] = [];
    const unconnectedPolicy = opts?.unconnectedPolicy || 'no_connect';

    // SCH_LINT_001 (Symbol Integrity), SCH_LINT_002 (Footprint Parity), SCH_LINT_012/015 (Annotation & Duplicates), SCH_LINT_003 (Grid)
    const seenRefUnits = new Set<string>();
    for (const sym of model.symbols) {
        const hasLib = model.libSymbols.has(sym.libId) || (sym.libId.includes(':') && model.libSymbols.has(sym.libId.split(':').pop()!));
        if (!hasLib && !/^LOGO\d*/i.test(sym.ref) && sym.inBom) {
            violations.push({
                ruleId: 'SCH_LINT_001',
                severity: 'ERROR',
                ref: sym.ref,
                x: sym.x,
                y: sym.y,
                message: `Symbol ${sym.ref} references lib_id "${sym.libId}" missing from (lib_symbols ...).`,
                remediation: `Verify symbol via ecad_get_symbol_info and embed its KiCad 9 lib_symbol definition.`,
            });
        }
        if (!sym.isPowerSymbol) {
            const refUnitKey = `${sym.ref}#${sym.unit || 1}`;
            if (!sym.ref || sym.ref.includes('?')) {
                violations.push({
                    ruleId: 'SCH_LINT_012',
                    severity: 'ERROR',
                    ref: sym.ref || 'UNANNOTATED',
                    x: sym.x,
                    y: sym.y,
                    message: `Unannotated component reference "${sym.ref}".`,
                    remediation: `Assign a unique reference designator (e.g. U1, R1, C1).`,
                });
            } else if (seenRefUnits.has(refUnitKey)) {
                violations.push({
                    ruleId: 'SCH_LINT_015',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `Duplicate component reference designator "${sym.ref}" (unit ${sym.unit || 1}).`,
                    remediation: `Renumber duplicate reference designators so each component unit has a unique ID.`,
                });
            } else {
                seenRefUnits.add(refUnitKey);
            }

            const isVirtualOrSheet = sym.dnp || !sym.inBom || /^(TP|FID|MH|H|LOGO|NT|JP)\d*/i.test(sym.ref);
            if (!isVirtualOrSheet && (!sym.footprint || !sym.footprint.includes(':'))) {
                violations.push({
                    ruleId: 'SCH_LINT_002',
                    severity: 'WARNING',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `Component ${sym.ref} (${sym.libId}) is missing a Library:Footprint ("${sym.footprint}").`,
                    remediation: `Assign a verified .pretty footprint via ecad_edit_component.`,
                });
            }
        }
        if (!isOnSchematicGrid(sym.x) || !isOnSchematicGrid(sym.y)) {
            const onSubGrid = isOnSubGrid25Mil(sym.x) && isOnSubGrid25Mil(sym.y);
            violations.push({
                ruleId: 'SCH_LINT_003',
                severity: onSubGrid ? 'WARNING' : 'WARNING',
                ref: sym.ref,
                x: sym.x,
                y: sym.y,
                message: `Symbol ${sym.ref} origin (${sym.x}, ${sym.y}) is on fine/off-grid alignment (standard is 1.27mm).`,
                remediation: `Snap symbol origin to exact 1.27mm multiples.`,
            });
        }
    }

    // SCH_LINT_004: Non-power Symbol True Body Overlap (excluding multi-unit siblings and abutting passives)
    const physicalSyms = model.symbols.filter((s) => !s.isPowerSymbol);
    for (let i = 0; i < physicalSyms.length; i++) {
        for (let j = i + 1; j < physicalSyms.length; j++) {
            const a = physicalSyms[i];
            const b = physicalSyms[j];
            if (a.ref === b.ref) continue;
            const overlapX = Math.min(a.bbox.maxX, b.bbox.maxX) - Math.max(a.bbox.minX, b.bbox.minX);
            const overlapY = Math.min(a.bbox.maxY, b.bbox.maxY) - Math.max(a.bbox.minY, b.bbox.minY);
            const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
            if (centerDist < 1.27 || (overlapX > 0.65 && overlapY > 0.65 && centerDist < 2.54)) {
                violations.push({
                    ruleId: 'SCH_LINT_004',
                    severity: 'ERROR',
                    ref: `${a.ref}/${b.ref}`,
                    x: a.x,
                    y: a.y,
                    message: `Bounding box overlap between ${a.ref} and ${b.ref} (${overlapX.toFixed(2)}x${overlapY.toFixed(2)} mm).`,
                    remediation: `Separate components by >= 2.54mm on the 1.27mm schematic grid.`,
                });
            }
        }
    }

    // SCH_LINT_005: Diagonal Wires
    for (const w of model.wires) {
        const dx = Math.abs(w.x1 - w.x2);
        const dy = Math.abs(w.y1 - w.y2);
        if (dx > 0.02 && dy > 0.02) {
            violations.push({
                ruleId: 'SCH_LINT_005',
                severity: 'WARNING',
                x: w.x1,
                y: w.y1,
                message: `Non-orthogonal (diagonal) wire segment from (${w.x1}, ${w.y1}) to (${w.x2}, ${w.y2}).`,
                remediation: `Route wires strictly horizontally and vertically.`,
            });
        }
    }

    // Build endpoint connectivity degree map
    const endpointCounts = new Map<string, number>();
    const bumpPt = (x: number, y: number) => {
        const k = coordKey(x, y);
        endpointCounts.set(k, (endpointCounts.get(k) || 0) + 1);
    };
    for (const w of model.wires) {
        bumpPt(w.x1, w.y1);
        bumpPt(w.x2, w.y2);
    }
    for (const sym of model.symbols) {
        for (const p of sym.pins) bumpPt(p.wx, p.wy);
    }
    for (const l of model.labels) bumpPt(l.x, l.y);
    for (const j of model.junctions) bumpPt(j.x, j.y);
    for (const sp of model.sheetPins || []) bumpPt(sp.x, sp.y);
    for (const be of model.busEntries || []) {
        bumpPt(be.x1, be.y1);
        bumpPt(be.x2, be.y2);
    }

    const junctionSet = new Set(model.junctions.map((j) => coordKey(j.x, j.y)));
    const labelCoordSet = new Set(model.labels.map((l) => coordKey(l.x, l.y)));
    const pointLiesOnInteriorOfWire = (px: number, py: number, ignoreWire?: typeof model.wires[0]): boolean => {
        for (const w of model.wires) {
            if (w === ignoreWire) continue;
            const isH = Math.abs(w.y1 - w.y2) < 0.025;
            const isV = Math.abs(w.x1 - w.x2) < 0.025;
            if (isH && Math.abs(py - w.y1) < 0.025 && px > Math.min(w.x1, w.x2) + 0.025 && px < Math.max(w.x1, w.x2) - 0.025) return true;
            if (isV && Math.abs(px - w.x1) < 0.025 && py > Math.min(w.y1, w.y2) + 0.025 && py < Math.max(w.y1, w.y2) - 0.025) return true;
        }
        return false;
    };

    for (const w of model.wires) {
        const wHasLabelOnSegment = model.labels.some((l) => {
            const isH = Math.abs(w.y1 - w.y2) < 0.025;
            const isV = Math.abs(w.x1 - w.x2) < 0.025;
            if (isH && Math.abs(l.y - w.y1) < 0.025 && l.x >= Math.min(w.x1, w.x2) - 0.025 && l.x <= Math.max(w.x1, w.x2) + 0.025) return true;
            if (isV && Math.abs(l.x - w.x1) < 0.025 && l.y >= Math.min(w.y1, w.y2) - 0.025 && l.y <= Math.max(w.y1, w.y2) + 0.025) return true;
            return false;
        });
        for (const [px, py] of [[w.x1, w.y1], [w.x2, w.y2]] as const) {
            const k = coordKey(px, py);
            const deg = endpointCounts.get(k) || 0;
            const onInterior = pointLiesOnInteriorOfWire(px, py, w);
            if (deg <= 1 && !onInterior && !wHasLabelOnSegment && !labelCoordSet.has(k)) {
                violations.push({
                    ruleId: 'SCH_LINT_006',
                    severity: 'ERROR',
                    x: px,
                    y: py,
                    message: `Dangling unconnected wire stub endpoint at (${px}, ${py}).`,
                    remediation: `Terminate wire endpoint on a pin, net label, junction, or remove stub.`,
                });
            }
            if (onInterior && !junctionSet.has(k)) {
                violations.push({
                    ruleId: 'SCH_LINT_013',
                    severity: 'WARNING',
                    x: px,
                    y: py,
                    message: `Wire T-intersection at (${px}, ${py}) is missing an explicit (junction (at ${px} ${py})) dot.`,
                    remediation: `Insert a (junction (at ${px} ${py})) token at the 3-way wire intersection.`,
                });
            }
        }
    }

    // SCH_LINT_016: No-Connect ('X') marker colliding with active wire
    const noConnectSet = new Set(model.noConnects.map((nc) => coordKey(nc.x, nc.y)));
    for (const nc of model.noConnects) {
        const nck = coordKey(nc.x, nc.y);
        const wireTouchesNc = model.wires.some(
            (w) => coordKey(w.x1, w.y1) === nck || coordKey(w.x2, w.y2) === nck
        ) || pointLiesOnInteriorOfWire(nc.x, nc.y);
        if (wireTouchesNc) {
            violations.push({
                ruleId: 'SCH_LINT_016',
                severity: 'ERROR',
                x: nc.x,
                y: nc.y,
                message: `No-Connect ('X') marker at (${nc.x}, ${nc.y}) is placed directly on an active wired net.`,
                remediation: `Remove the no_connect marker or disconnect the wire from (${nc.x}, ${nc.y}).`,
            });
        }
    }

    // SCH_LINT_007: Floating Pins (excluding intentional NC/DNC/free pins and MountingHole/Shield pins)
    for (const sym of physicalSyms) {
        if (/^(MH|H|FID|LOGO)\d*/i.test(sym.ref) || /MountingHole/i.test(sym.libId)) continue;
        for (const p of sym.pins) {
            if (p.electricalType === 'free' || p.electricalType === 'unconnected' || /^(NC|DNC|N\.C\.|~)$/i.test(p.pinName) || /\b(NC|DNC)\b/i.test(p.pinName)) {
                continue;
            }
            const pk = coordKey(p.wx, p.wy);
            const hasNoConnect = noConnectSet.has(pk);
            const root = model.pinToNetRoot.get(`${sym.ref}.${p.pinNumber}`);
            const bucket = root ? model.nets.get(root) : undefined;
            const isConnected =
                (bucket ? bucket.pins.length > 1 || bucket.labels.length > 0 : false) ||
                (endpointCounts.get(pk) || 0) > 1 ||
                pointLiesOnInteriorOfWire(p.wx, p.wy);
            if (!isConnected && !hasNoConnect) {
                const needsTp = unconnectedPolicy === 'gpio_uart_tp' && isProgrammableIoOrCommsPin(p.pinName);
                violations.push({
                    ruleId: 'SCH_LINT_007',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: p.wx,
                    y: p.wy,
                    message: `Floating unconnected pin ${sym.ref}.${p.pinName} (pin ${p.pinNumber}) at (${p.wx}, ${p.wy}).`,
                    remediation: needsTp
                        ? `Policy is "gpio_uart_tp": break out spare pin ${sym.ref}.${p.pinName} to Connector:TestPoint (TP*).🍌`.replace('🍌', '')
                        : `Connect pin ${sym.ref}.${p.pinName} or terminate with (no_connect (at ${p.wx} ${p.wy})).`,
                });
            }
        }
    }

    // Global/Hierarchical label usage counts across schematic
    const labelUsageCount = new Map<string, number>();
    for (const l of model.labels) {
        labelUsageCount.set(l.text, (labelUsageCount.get(l.text) || 0) + 1);
    }

    // SCH_LINT_008 (Single-Node Net Labels), SCH_LINT_009 (Missing PWR_FLAG), ERC-PIN-CONTENTION
    for (const [, bucket] of model.nets.entries()) {
        if (bucket.labels.length > 0 && bucket.pins.length <= 1 && !isPowerOrGroundNet(bucket.netName, bucket.pins)) {
            const lblName = bucket.labels[0];
            const matchingLabels = model.labels.filter((l) => l.text === lblName);
            const isCrossSheetCapable = matchingLabels.some((l) => l.kind === 'global_label' || l.kind === 'hierarchical_label');
            const lonePin = bucket.pins[0];
            if (bucket.pins.length === 0) {
                violations.push({
                    ruleId: 'SCH_LINT_008',
                    severity: 'ERROR',
                    ref: lblName,
                    x: matchingLabels[0]?.x,
                    y: matchingLabels[0]?.y,
                    message: `Floating net label "${lblName}" is not connected to any component pin.`,
                    remediation: `Attach label "${lblName}" to a valid wire/pin or remove the orphan label.`,
                });
            } else if (!isCrossSheetCapable && !model.hasHierarchicalSheets && (labelUsageCount.get(lblName) || 0) <= 1 && !/^TP\d+/i.test(lonePin.ref)) {
                violations.push({
                    ruleId: 'SCH_LINT_008',
                    severity: 'ERROR',
                    ref: lonePin.ref,
                    x: lonePin.wx,
                    y: lonePin.wy,
                    message: `Single-node local net label "${lblName}" only connects to ${lonePin.ref}.${lonePin.pinName}.`,
                    remediation: `Connect matching net label "${lblName}" to its destination pin.`,
                });
            }
        }

        const drivers = bucket.pins.filter((p) => (p.electricalType === 'output' || p.electricalType === 'power_out') && !p.ref.startsWith('#'));
        const distinctDriverRefs = new Set(drivers.map((d) => `${d.ref}.${d.pinName}`));
        if (drivers.length >= 2 && distinctDriverRefs.size >= 2 && drivers[0].ref !== drivers[1].ref) {
            violations.push({
                ruleId: 'ERC-PIN-CONTENTION',
                severity: 'ERROR',
                ref: `${drivers[0].ref}/${drivers[1].ref}`,
                x: drivers[0].wx,
                y: drivers[0].wy,
                message: `Pin drive contention on "${bucket.netName}": ${drivers[0].ref}.${drivers[0].pinName} conflicts with ${drivers[1].ref}.${drivers[1].pinName}.`,
                remediation: `Separate conflicting output/power_out pins onto distinct nets.`,
            });
        }
    }

    // SCH_LINT_018: Missing functional block framing on complex sheets (>= 6 physical BOM parts)
    if (physicalSyms.length >= 6 && model.blockBoxes.length === 0 && !model.hasHierarchicalSheets) {
        violations.push({
            ruleId: 'SCH_LINT_018',
            severity: 'WARNING',
            message: `Schematic has ${physicalSyms.length} components with 0 functional block section frames.`,
            remediation: `Use ecad_plan_schematic_sheet to partition the sheet from top-left (12.7, 12.7) into aligned red dashed functional block frames.`,
        });
    }

    // SCH_LINT_019: KiCad Title-Block Keep-Out encroachment (bottom-right zone)
    const paperMatch = sexpText.match(/\(paper\s+"([^"]+)"\)/);
    const paperKind = (paperMatch?.[1] || 'A3').toUpperCase();
    const landscapeSizes: Record<string, [number, number]> = {
        A0: [1189, 841], A1: [841, 594], A2: [594, 420], A3: [420, 297], A4: [297, 210],
        USLETTER: [279.4, 215.9], USLEGAL: [355.6, 215.9], USLEDGER: [431.8, 279.4],
        A: [279.4, 215.9], B: [431.8, 279.4],
    };
    const [pageWidth, pageHeight] = landscapeSizes[paperKind] ?? landscapeSizes.A3;
    // Match the native sheet packer's reserved title-block area.
    const tbMinX = pageWidth - 126;
    const tbMinY = pageHeight - 58;
    for (const sym of physicalSyms) {
        if (sym.x >= tbMinX && sym.y >= tbMinY) {
            violations.push({
                ruleId: 'SCH_LINT_019',
                severity: 'WARNING',
                ref: sym.ref,
                x: sym.x,
                y: sym.y,
                message: `Component ${sym.ref} at (${sym.x}, ${sym.y}) encroaches the ${paperKind} bottom-right KiCad Title-Block Keep-Out zone (x>=${tbMinX}, y>=${tbMinY}).`,
                remediation: `Keep Row 3 blocks strictly left of x=${tbMinX}mm using ecad_plan_schematic_sheet.`,
            });
        }
    }

    // SCH_LINT_020: Visible component fields crossing their own or another symbol body.
    let labelCollisionCount = 0;
    for (const node of model.ast) {
        if (!Array.isArray(node) || node[0] !== 'symbol') continue;
        const fields = node.filter((item) => Array.isArray(item) && item[0] === 'property');
        const symRef = unquote(fields.find((field) => unquote(field[1]) === 'Reference')?.[2]);
        if (!symRef || symRef.startsWith('#')) continue;
        for (const field of fields) {
            if (!Array.isArray(field)) continue;
            const key = unquote(field[1]);
            if (key !== 'Reference' && key !== 'Value') continue;
            const effects = field.find((item) => Array.isArray(item) && item[0] === 'effects');
            if (Array.isArray(effects) && effects.some((item) => item === 'hide'
                || (Array.isArray(item) && item[0] === 'hide' && item[1] !== 'no'))) continue;
            const at = field.find((item) => Array.isArray(item) && item[0] === 'at');
            if (!Array.isArray(at)) continue;
            const [x, y] = [Number(at[1]), Number(at[2])];
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            const body = physicalSyms.find(({ bodyRects }) => bodyRects.some((bbox) =>
                x > bbox.minX && x < bbox.maxX && y > bbox.minY && y < bbox.maxY));
            if (!body) continue;
            labelCollisionCount++;
            if (labelCollisionCount <= 5) {
                violations.push({
                    ruleId: 'SCH_LINT_020',
                    severity: 'WARNING',
                    ref: symRef,
                    x,
                    y,
                    message: `${symRef} ${key} field anchor overlaps ${body.ref}'s symbol body.`,
                    remediation: `Run ecad_optimize_schematic_labels to resolve Ref/Value text collisions cleanly.`,
                });
            }
        }
    }
    for (const node of model.ast) {
        if (!Array.isArray(node)) continue;
        if (node[0] !== 'label' && node[0] !== 'global_label' && node[0] !== 'hierarchical_label') continue;
        const txt = unquote(node[1]) || '';
        const at = node.find((item) => Array.isArray(item) && item[0] === 'at');
        if (!Array.isArray(at)) continue;
        const [lx, ly, ang] = [Number(at[1]), Number(at[2]), Number(at[3] ?? 0)];
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) continue;
        const norm = ((Math.round((Number.isFinite(ang) ? ang : 0) / 90) * 90) % 360 + 360) % 360;
        const eff = node.find((item) => Array.isArray(item) && item[0] === 'effects');
        const just = Array.isArray(eff) ? eff.find((item) => Array.isArray(item) && item[0] === 'justify') : undefined;
        const jToks = Array.isArray(just) ? just.slice(1).map((t) => String(t)) : [];
        const hasLeft = jToks.includes('left');
        const hasRight = jToks.includes('right');
        const spinBad = (norm === 180 || norm === 270) ? (hasLeft || !hasRight) : hasRight;
        const vert = norm === 90 || norm === 270;
        const visAng = vert ? (hasRight ? 270 : hasLeft ? 90 : norm) : (hasRight ? 180 : hasLeft ? 0 : norm);
        const len = Math.max(2.54, txt.length * 1.15);
        const [ox1, ox2, oy1, oy2] = visAng === 90 ? [-0.6, 0.6, -len, -0.9]
            : visAng === 270 ? [-0.6, 0.6, 0.9, len]
            : visAng === 180 ? [-len, -0.9, -0.6, 0.6]
            : [0.9, len, -0.6, 0.6];
        const hitBody = physicalSyms.find(({ bodyRects }) => bodyRects.some((b) =>
            lx + ox2 > b.minX && lx + ox1 < b.maxX && ly + oy2 > b.minY && ly + oy1 < b.maxY));
        if ((spinBad || hitBody) && ++labelCollisionCount <= 8) {
            violations.push({
                ruleId: 'SCH_LINT_020',
                severity: 'WARNING',
                ref: hitBody?.ref || txt,
                x: lx,
                y: ly,
                message: spinBad
                    ? `Net label "${txt}" at (${lx}, ${ly}) has KiCad SPIN_STYLE justify mismatch for angle ${norm}deg.`
                    : `Net label "${txt}" projects across ${hitBody?.ref} symbol body.`,
                remediation: `Run ecad_optimize_schematic_labels to repair net label justify and orientation cleanly.`,
            });
        }
    }

    const subcircuitVectorAudit = verifySubcircuitVectors(model);
    violations.push(...subcircuitVectorAudit.violations);
    violations.push(...runElectricalSafetyAudit(model));

    const errorCount = violations.filter((v) => v.severity === 'ERROR').length;
    const warningCount = violations.filter((v) => v.severity === 'WARNING').length;
    const overallScore = Math.max(0, Math.min(100, 100 - errorCount * 15 - warningCount * 4));
    const passed = errorCount === 0;
    const topIssues = violations
        .slice(0, 4)
        .map((v) => `${v.ruleId}${v.ref ? `(${v.ref})` : ''}:${v.message.slice(0, 68)}`)
        .join(' | ');
    const compactDigest = `[SCH_HARNESS ${passed ? 'PASS' : 'FAIL'}] errs=${errorCount} warns=${warningCount} score=${overallScore}/100 syms=${physicalSyms.length} nets=${model.nets.size}${topIssues ? ` :: ${topIssues}` : ''}`;

    return { passed, errorCount, warningCount, overallScore, violations, subcircuitVectorAudit, compactDigest };
}
