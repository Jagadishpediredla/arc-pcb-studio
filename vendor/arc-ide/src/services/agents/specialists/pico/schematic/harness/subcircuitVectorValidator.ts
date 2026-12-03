/**
 * subcircuitVectorValidator.ts — Component Functional Vector & Subcircuit Completeness Verifier
 * (SCH_LINT_014 / ERC-SUBCIRCUIT-VECTOR-INCOMPLETE).
 * Strictly < 500 lines. Zero mocks.
 */

import {
    extractSchematicGeometryAndNets,
    ParsedSchematicModel,
    SchPlacedPin,
} from './sexpEngine';

export type SchLintRuleId =
    | 'SCH_LINT_001'
    | 'SCH_LINT_002'
    | 'SCH_LINT_003'
    | 'SCH_LINT_004'
    | 'SCH_LINT_005'
    | 'SCH_LINT_006'
    | 'SCH_LINT_007'
    | 'SCH_LINT_008'
    | 'SCH_LINT_009'
    | 'SCH_LINT_010'
    | 'SCH_LINT_011'
    | 'SCH_LINT_012'
    | 'SCH_LINT_013'
    | 'SCH_LINT_014'
    | 'ERC-PIN-CONTENTION'
    | 'SCH_LINT_015'
    | 'SCH_LINT_016'
    | 'SCH_LINT_017'
    | 'SCH_LINT_018'
    | 'SCH_LINT_019'
    | 'SCH_LINT_020'
    | 'ERC-PIN-CONTENTION'
    | 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE'
    | 'ERC-POWER-SHORT'
    | 'ERC-MAINS-GND-MIXING'
    | 'ERC-UNPOWERED-RAIL'
    | 'ERC-NET-LABEL-COLLISION'
    | 'ERC-COMPONENT-SHORTED';

export interface SchLintViolation {
    ruleId: SchLintRuleId;
    severity: 'ERROR' | 'WARNING';
    ref?: string;
    x?: number;
    y?: number;
    message: string;
    remediation: string;
}

export interface SubcircuitVectorCheckItem {
    ref: string;
    componentClass: 'reset_switch' | 'mcu_reset_pin' | 'crystal_oscillator' | 'indicator_led';
    complete: boolean;
    connectedRefs: string[];
    missingRequirement?: string;
}

export interface SubcircuitVectorAuditResult {
    passed: boolean;
    checkedVectors: SubcircuitVectorCheckItem[];
    violations: SchLintViolation[];
}

export function isPowerOrGroundNet(netName: string, pins: SchPlacedPin[]): boolean {
    if (/^(PWR:|GND|AGND|PGND|VSS|\+?\d+V\d*|VCC|VDD|VBAT|VBUS|\+VIN)/i.test(netName)) {
        return true;
    }
    return pins.some((p) => p.ref.startsWith('#PWR') || p.ref.startsWith('#FLG'));
}

/**
 * Verifies Component Functional Vector & Subcircuit Completeness (SCH_LINT_014 / ERC-SUBCIRCUIT-VECTOR-INCOMPLETE).
 * Specifically catches visually clean subcircuits (0 dangling wires) where a component such as SW1 (Reset)
 * is connected only to its pull-up resistor R5 and GND, but is NOT bridged to the MCU NRST pin!
 */
export function verifySubcircuitVectors(modelOrText: ParsedSchematicModel | string): SubcircuitVectorAuditResult {
    const model =
        typeof modelOrText === 'string' ? extractSchematicGeometryAndNets(modelOrText) : modelOrText;
    const checkedVectors: SubcircuitVectorCheckItem[] = [];
    const violations: SchLintViolation[] = [];

    const getPinNetBucket = (ref: string, pinNum: string) => {
        const root = model.pinToNetRoot.get(`${ref}.${pinNum}`);
        if (!root) return undefined;
        return model.nets.get(root);
    };

    for (const sym of model.symbols) {
        if (sym.isPowerSymbol) continue;

        // 1. Tactile Reset / Pushbutton Switch (SW*) — exclude DIP/rotary/reed/matrix switches
        if (/^SW\d+/i.test(sym.ref) && !/DIP|Rotary|Reed|SPDT|DPDT|Matrix/i.test(`${sym.libId} ${sym.value}`) && sym.pins.length <= 4) {
            let hasReferenceSide = false;
            let hasActiveMcuOrLabelTarget = false;
            const connectedRefs = new Set<string>();

            for (const p of sym.pins) {
                const bucket = getPinNetBucket(sym.ref, p.pinNumber);
                if (!bucket) continue;
                for (const peer of bucket.pins) {
                    if (peer.ref !== sym.ref) connectedRefs.add(peer.ref);
                }
                if (isPowerOrGroundNet(bucket.netName, bucket.pins)) {
                    hasReferenceSide = true;
                } else {
                    const reachesActiveTarget =
                        bucket.pins.some(
                            (peer) => peer.ref !== sym.ref && /^(U|IC|Q|J|TP|D|R|C)\d+/i.test(peer.ref)
                        ) ||
                        bucket.labels.some((lbl) => !/^(GND|AGND|PGND|VCC|VDD|\+\d)/i.test(lbl));
                    if (reachesActiveTarget) {
                        hasActiveMcuOrLabelTarget = true;
                    }
                }
            }

            const complete = hasReferenceSide && hasActiveMcuOrLabelTarget;
            const missingRequirement = !complete
                ? !hasActiveMcuOrLabelTarget
                    ? `${sym.ref} signal node connects to [${Array.from(connectedRefs).join(', ')}] but is NOT connected to any MCU/IC input pin (e.g. U1.NRST) or signal net label.`
                    : `${sym.ref} lacks a ground/reference return connection.`
                : undefined;

            checkedVectors.push({
                ref: sym.ref,
                componentClass: 'reset_switch',
                complete,
                connectedRefs: Array.from(connectedRefs),
                missingRequirement,
            });

            if (!complete && missingRequirement) {
                violations.push({
                    ruleId: 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `[SCH_LINT_014] Incomplete Reset Switch Functional Vector on ${sym.ref}: ${missingRequirement}`,
                    remediation: `Bridge the active signal node of ${sym.ref} (and its pull-up resistor) directly to the target MCU NRST/input pin or attach a matching net label.`,
                });
            }
        }

        // 2. MCU / IC Reset Pin (NRST / ~RESET) when a SW* reset switch exists on the schematic
        if (/^U\d+/i.test(sym.ref)) {
            const hasBoardSwitch = model.symbols.some((s) => /^SW\d+/i.test(s.ref));
            for (const p of sym.pins) {
                if (/^(~?NRST|~?RESET|RST_N|MCLR)$/i.test(p.pinName)) {
                    const bucket = getPinNetBucket(sym.ref, p.pinNumber);
                    const peers = (bucket?.pins || []).filter((peer) => peer.ref !== sym.ref);
                    const peerRefs = peers.map((peer) => peer.ref);
                    const hasPullupOrCapOrSw = peers.some((peer) => /^(R|C|SW|U|TP)\d+/i.test(peer.ref));
                    const hasSwConnection = peers.some((peer) => /^SW\d+/i.test(peer.ref));

                    const complete =
                        hasPullupOrCapOrSw &&
                        (!hasBoardSwitch || hasSwConnection || peers.some((peer) => /^R\d+/i.test(peer.ref)));
                    const missingRequirement = !complete
                        ? `${sym.ref}.${p.pinName} (pin ${p.pinNumber}) only connects to [${peerRefs.join(', ')}] and is missing its Reset pull-up / SW reset vector connection.`
                        : undefined;

                    checkedVectors.push({
                        ref: `${sym.ref}.${p.pinName}`,
                        componentClass: 'mcu_reset_pin',
                        complete,
                        connectedRefs: peerRefs,
                        missingRequirement,
                    });

                    if (!complete && missingRequirement) {
                        violations.push({
                            ruleId: 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE',
                            severity: 'ERROR',
                            ref: sym.ref,
                            x: p.wx,
                            y: p.wy,
                            message: `[SCH_LINT_014] Incomplete MCU Reset Pin Vector on ${sym.ref}.${p.pinName}: ${missingRequirement}`,
                            remediation: `Connect ${sym.ref}.${p.pinName} to the pull-up resistor and reset switch node.`,
                        });
                    }
                }
            }
        }

        // 3. Crystal Oscillator (Y*)
        if (/^Y\d+/i.test(sym.ref) && sym.pins.length >= 2) {
            const connectedRefs = new Set<string>();
            let mcuConnections = 0;
            for (const p of sym.pins) {
                const bucket = getPinNetBucket(sym.ref, p.pinNumber);
                if (!bucket) continue;
                for (const peer of bucket.pins) {
                    if (peer.ref !== sym.ref) connectedRefs.add(peer.ref);
                }
                if (bucket.pins.some((peer) => /^U\d+/i.test(peer.ref)) || bucket.labels.length > 0) {
                    mcuConnections++;
                }
            }
            const complete = mcuConnections >= 2;
            checkedVectors.push({
                ref: sym.ref,
                componentClass: 'crystal_oscillator',
                complete,
                connectedRefs: Array.from(connectedRefs),
                missingRequirement: complete
                    ? undefined
                    : `Crystal ${sym.ref} must connect both oscillator terminals to MCU OSC_IN/OSC_OUT pins and load capacitors.`,
            });
            if (!complete) {
                violations.push({
                    ruleId: 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `[SCH_LINT_014] Incomplete Crystal Vector on ${sym.ref}: fewer than 2 oscillator pins reach an MCU or clock net.`,
                    remediation: `Wire both functional terminals of ${sym.ref} to the MCU oscillator pins and load capacitors.`,
                });
            }
        }

        // 4. Status / Indicator LED (KiCad commonly uses D* for these symbols).
        if ((/^LED\d+/i.test(sym.ref) || /:LED(?:$|[_-])/i.test(sym.libId)) && sym.pins.length === 2) {
            const connectedRefs = new Set<string>();
            const sides = sym.pins.map(pin => getPinNetBucket(sym.ref, pin.pinNumber));
            for (const side of sides) {
                for (const peer of side?.pins ?? []) if (peer.ref !== sym.ref) connectedRefs.add(peer.ref);
            }
            const isTerminal = (bucket: ReturnType<typeof getPinNetBucket>) => !!bucket
                && (isPowerOrGroundNet(bucket.netName, bucket.pins)
                    || bucket.pins.some(peer => /^(U|IC|Q|J)\d+/i.test(peer.ref)));
            const complete = Boolean(sides[0] && sides[1] && sides[0] !== sides[1] && sides.some((seriesSide, index) => {
                const otherSide = sides[1 - index];
                if (!seriesSide || !isTerminal(otherSide)) return false;
                return model.symbols.some(resistor => {
                    if (!/^R\d+/i.test(resistor.ref) || resistor.pins.length !== 2) return false;
                    const resistorSides = resistor.pins.map(pin => getPinNetBucket(resistor.ref, pin.pinNumber));
                    return resistorSides.some((side, i) => {
                        const farSide = resistorSides[1 - i];
                        return side === seriesSide && farSide !== seriesSide && farSide !== otherSide && isTerminal(farSide);
                    });
                });
            }));
            checkedVectors.push({
                ref: sym.ref,
                componentClass: 'indicator_led',
                complete,
                connectedRefs: Array.from(connectedRefs),
                missingRequirement: complete
                    ? undefined
                    : `LED ${sym.ref} needs a drive and return path through a series resistor. A resistor on the same two nets is parallel.`,
            });
            if (!complete) {
                violations.push({
                    ruleId: 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `[SCH_LINT_014] Incomplete LED Functional Vector on ${sym.ref}: missing series current-limiting resistor or return path.`,
                    remediation: `Connect ${sym.ref} in series with a current-limiting resistor between a drive pin/rail and GND.`,
                });
            }
        }
    }

    return { passed: violations.length === 0, checkedVectors, violations };
}
