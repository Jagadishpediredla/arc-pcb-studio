/**
 * electricalSafetyAudit.ts — Critical Power-Rail Short (ERC-POWER-SHORT),
 * AC Mains / Logic GND Isolation (ERC-MAINS-GND-MIXING), Unpowered Rail Detection
 * (ERC-UNPOWERED-RAIL), Voltage-Domain Level Mismatch, Missing Pull-ups & Single-Pad CT Checks.
 * Strictly < 500 lines. Zero mocks.
 */

import { ParsedSchematicModel, SchNetBucket } from './sexpEngine';
import { SchLintViolation } from './subcircuitVectorValidator';

const LOGIC_GND_REGEX = /^(GND|VSS|DGND|AGND|PGND|GNDA|GNDD|GND_.*|0V|COM)$/i;
const MAINS_NET_REGEX = /^(VAC|AC_L|AC_N|LINE|NEUTRAL|MAINS.*|230VAC|120VAC)$/i;
const POWER_RAIL_NAME_REGEX = /^(\+\d+V\d*|\+VIN|VCC|VDD|VBUS|VBAT|VAC|5V|3V3|12V)$/i;

function isLogicGndName(name: string): boolean {
    return LOGIC_GND_REGEX.test(name.trim());
}

function isMainsNetName(name: string): boolean {
    return MAINS_NET_REGEX.test(name.trim());
}

function isPositiveOrMainsPowerRail(name: string): boolean {
    return POWER_RAIL_NAME_REGEX.test(name.trim()) || isMainsNetName(name);
}

/**
 * Infers an IC's supply voltage domain ('5V' | '3V3' | null) from the power rails connected to its pins.
 */
function inferIcVoltageDomain(
    symRef: string,
    symValue: string,
    model: ParsedSchematicModel
): '5V' | '3V3' | null {
    const rails = new Set<string>();
    const sym = model.symbols.find((s) => s.ref === symRef);
    if (!sym) return null;
    for (const p of sym.pins) {
        const root = model.pinToNetRoot.get(`${sym.ref}.${p.pinNumber}`);
        const b = root ? model.nets.get(root) : undefined;
        if (!b) continue;
        for (const pr of b.powerRails) rails.add(pr.toUpperCase());
        for (const lb of b.labels) rails.add(lb.toUpperCase());
    }
    if (rails.has('+3V3') || rails.has('3V3') || /ESP|STM32|RP2040|NRF52/i.test(symValue)) {
        if (!rails.has('+5V') && !rails.has('5V')) return '3V3';
    }
    if (rails.has('+5V') || rails.has('5V') || /ATMEGA328|UNO|ARDUINO|5V/i.test(symValue)) {
        return '5V';
    }
    return null;
}

export function runElectricalSafetyAudit(model: ParsedSchematicModel): SchLintViolation[] {
    const violations: SchLintViolation[] = [];
    const compToNets = new Map<string, Set<string>>();
    const capacitorRefs = new Set(model.symbols
        .filter(({ libId }) => /^(Device:C(?:$|_)|Capacitor_)/i.test(libId))
        .map(({ ref }) => ref));
    const esp8266Components = new Set(model.symbols.filter((sym) => /ESP8266/i.test(sym.libId)).map((sym) => sym.ref));

    for (const [, bucket] of model.nets.entries()) {
        const physicalPins = bucket.pins.filter((p) => !p.ref.startsWith('#'));

        // 1. SCH_LINT_015 / ERC-POWER-SHORT: Merged distinct #PWR power rails on one net root
        const distinctPowerRails = Array.from(new Set(bucket.powerRails));
        if (distinctPowerRails.length >= 2) {
            const sample = physicalPins[0];
            const pinList = physicalPins.slice(0, 6).map((p) => `${p.ref}.${p.pinNumber}`).join(', ');
            violations.push({
                ruleId: 'ERC-POWER-SHORT',
                severity: 'ERROR',
                ref: sample?.ref || distinctPowerRails.join('/'),
                x: sample?.wx,
                y: sample?.wy,
                message: `[SCH_LINT_015] DEAD SHORT: Power rails [${distinctPowerRails.join(' <-> ')}] merged into one net touching [${pinList || 'wire bridge'}].`,
                remediation: `Remove the bridging wire(s) shorting ${distinctPowerRails.join(' and ')} and verify connector pinout polarity.`,
            });
        }

        // Collect all net names attached to each non-power component for connector/relay isolation audit
        const netNames = new Set<string>([...distinctPowerRails, ...bucket.labels]);
        for (const p of physicalPins) {
            if (!compToNets.has(p.ref)) compToNets.set(p.ref, new Set());
            const set = compToNets.get(p.ref)!;
            for (const nn of netNames) set.add(nn);
        }

        // 1b. ERC-NET-LABEL-COLLISION: Multiple distinct local/global net labels shorted on the same net
        const distinctUserLabels = Array.from(new Set(bucket.labels.filter((l) => !bucket.powerRails.includes(l))));
        if (distinctUserLabels.length >= 2 && !model.hasHierarchicalSheets) {
            const sample = physicalPins[0];
            violations.push({
                ruleId: 'ERC-NET-LABEL-COLLISION',
                severity: 'ERROR',
                ref: distinctUserLabels.join('/'),
                x: sample?.wx,
                y: sample?.wy,
                message: `Conflicting net labels [${distinctUserLabels.join(' <-> ')}] attached to the same electrical wire/net.`,
                remediation: `Remove duplicate net label or split the shorted wire between ${distinctUserLabels.join(' and ')}.`,
            });
        }

        // 2. SCH_LINT_017 / ERC-UNPOWERED-RAIL: Non-GND rail feeding loads with zero power source
        const positiveRails = distinctPowerRails.filter((r) => isPositiveOrMainsPowerRail(r) && !isLogicGndName(r));
        const capOnlyRail = [...new Set([...distinctPowerRails, ...bucket.labels])]
            .find((name) => POWER_RAIL_NAME_REGEX.test(name) && !isMainsNetName(name));
        if (capOnlyRail && !model.hasHierarchicalSheets && physicalPins.length > 0
            && physicalPins.every(({ ref }) => capacitorRefs.has(ref))) {
            const sample = physicalPins[0];
            violations.push({
                ruleId: 'ERC-UNPOWERED-RAIL',
                severity: 'WARNING',
                ref: sample.ref,
                x: sample.wx,
                y: sample.wy,
                message: `Supply "${capOnlyRail}" connects only to capacitors. No source or load is connected to this net.`,
                remediation: `Check the rail name and connect this capacitor bank to the intended supply or load. A PWR_FLAG does not supply power.`,
            });
        }
        const hasPhysicalPowerSource = (b: SchNetBucket): boolean =>
            b.hasPwrFlag ||
            model.hasHierarchicalSheets ||
            b.pins.some(
                (p) =>
                    (!p.ref.startsWith('#FLG') && (p.electricalType === 'power_out' || p.electricalType === 'output' || p.electricalType === 'passive')) ||
                    /^(BT|V|PS|J|CON|USB|P|U|Q|L|FB|F|D|R|SW|TP)\d*/i.test(p.ref)
            );
        for (const rail of positiveRails) {
            if (physicalPins.length > 0 && !hasPhysicalPowerSource(bucket)) {
                const sample = physicalPins[0];
                violations.push({
                    ruleId: 'ERC-UNPOWERED-RAIL',
                    severity: 'ERROR',
                    ref: rail,
                    x: sample?.wx,
                    y: sample?.wy,
                    message: `[SCH_LINT_017] Unpowered rail "${rail}" feeds ${physicalPins.length} pin(s) with no regulator power_out, battery, or power entry connector source (PWR_FLAG alone does not supply power).`,
                    remediation: `Add a dedicated power entry connector or voltage regulator feeding rail "${rail}".`,
                });
            }
        }
    }

    // Also detect named VAC/AC mains net referenced only by labels with no input connector/fuse source
    const namedMainsBuckets: SchNetBucket[] = [];
    for (const [, b] of model.nets.entries()) {
        if (b.labels.some((l) => isMainsNetName(l)) || b.powerRails.some((r) => isMainsNetName(r))) {
            namedMainsBuckets.push(b);
        }
    }
    for (const mb of namedMainsBuckets) {
        const pins = mb.pins.filter((p) => !p.ref.startsWith('#'));
        const hasMainsEntry = pins.some((p) => /^(J|CON|F|TB)\d+/i.test(p.ref) && !/Relay/i.test(p.ref));
        if (pins.length > 0 && !hasMainsEntry) {
            // Check if a relay switches VAC onto J2/J3: if no dedicated mains J_AC input terminal exists, flag
            const acNetLabel = mb.labels.find((l) => isMainsNetName(l)) || mb.powerRails[0] || 'VAC';
            violations.push({
                ruleId: 'ERC-UNPOWERED-RAIL',
                severity: 'ERROR',
                ref: acNetLabel,
                x: pins[0]?.wx,
                y: pins[0]?.wy,
                message: `[SCH_LINT_017] AC mains rail "${acNetLabel}" feeds [${pins.map((p) => p.ref).join(', ')}] with no AC mains input terminal/connector.`,
                remediation: `Add an isolated AC mains screw terminal / fuse entry feeding "${acNetLabel}".`,
            });
        }
    }

    // 3. SCH_LINT_016 / ERC-MAINS-GND-MIXING: Connector mixing AC Mains (VAC / switched AC) with Logic GND
    const mainsSwitchedNets = new Set<string>();
    for (const sym of model.symbols) {
        if (/^K\d+/i.test(sym.ref) || /relay/i.test(sym.libId)) {
            const kNets = compToNets.get(sym.ref);
            if (kNets && Array.from(kNets).some((n) => isMainsNetName(n))) {
                for (const kn of kNets) {
                    if (!isLogicGndName(kn) && !/^\+\d/.test(kn) && !/RELAY|COIL/i.test(kn)) {
                        mainsSwitchedNets.add(kn);
                    }
                }
            }
        }
    }

    for (const sym of model.symbols) {
        if (!/^J\d+/i.test(sym.ref) || sym.isPowerSymbol) continue;
        const jNets = compToNets.get(sym.ref);
        if (!jNets) continue;
        const hasLogicGnd = Array.from(jNets).some((n) => isLogicGndName(n));
        const hasMains = Array.from(jNets).some((n) => isMainsNetName(n) || mainsSwitchedNets.has(n));
        if (hasLogicGnd && hasMains) {
            violations.push({
                ruleId: 'ERC-MAINS-GND-MIXING',
                severity: 'ERROR',
                ref: sym.ref,
                x: sym.x,
                y: sym.y,
                message: `[SCH_LINT_016] SAFETY HAZARD: Connector ${sym.ref} (${sym.value}) mixes AC mains / switched VAC load return directly with logic GND.`,
                remediation: `Isolate AC load return onto a separate AC_NEUTRAL net and keep logic GND strictly behind opto/relay galvanic barrier.`,
            });
        }

        // HD44780 16x2 LCD Pin 1 (VSS/GND) vs Pin 2 (VDD/+5V) polarity check
        if (/LCD|16x2|HD44780/i.test(sym.value)) {
            const p1Root = model.pinToNetRoot.get(`${sym.ref}.1`);
            const p2Root = model.pinToNetRoot.get(`${sym.ref}.2`);
            const p1Bucket = p1Root ? model.nets.get(p1Root) : undefined;
            const p2Bucket = p2Root ? model.nets.get(p2Root) : undefined;
            const p1Has5V = p1Bucket?.powerRails.some((r) => /^\+?5V$/i.test(r));
            const p2HasGnd = p2Bucket?.powerRails.some((r) => isLogicGndName(r));
            if (p1Has5V && p2HasGnd) {
                violations.push({
                    ruleId: 'SCH_LINT_018',
                    severity: 'WARNING',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `[SCH_LINT_018] HD44780 16x2 LCD (${sym.ref}) Pin 1/Pin 2 polarity swapped: Pin 1 should be VSS/GND and Pin 2 should be VDD/+5V.`,
                    remediation: `Swap ${sym.ref}.1 to GND and ${sym.ref}.2 to +5V.`,
                });
            }
        }
    }

    // 4. SCH_LINT_018: Mixed-Voltage Level Mismatch (5V IC <-> 3.3V IC), Missing Pull-Ups, Single-Pad CT Windings
    const icDomains = new Map<string, '5V' | '3V3'>();
    for (const sym of model.symbols) {
        if (/^U\d+/i.test(sym.ref)) {
            const d = inferIcVoltageDomain(sym.ref, sym.value, model);
            if (d) icDomains.set(sym.ref, d);
        }
    }

    for (const [, bucket] of model.nets.entries()) {
        if (bucket.powerRails.length > 0) continue;
        const pins = bucket.pins.filter((p) => !p.ref.startsWith('#'));

        // Mixed 5V <-> 3.3V direct IC-to-IC signal without series resistor / level shifter
        const has5vIc = pins.some((p) => icDomains.get(p.ref) === '5V');
        const has3v3Ic = pins.some((p) => icDomains.get(p.ref) === '3V3');
        const hasPassiveBridge = pins.some((p) => /^(R|Q|D)\d+/i.test(p.ref));
        if (has5vIc && has3v3Ic && !hasPassiveBridge) {
            const sample = pins[0];
            violations.push({
                ruleId: 'SCH_LINT_018',
                severity: 'WARNING',
                ref: bucket.netName,
                x: sample?.wx,
                y: sample?.wy,
                message: `[SCH_LINT_018] Mixed-voltage direct signal "${bucket.netName}" connects 5V IC directly to 3.3V IC without a resistor divider or level shifter.`,
                remediation: `Insert a voltage divider or bidirectional MOSFET level shifter on "${bucket.netName}".`,
            });
        }

        // Classic ESP32 permits IO2 to float or stay low during bootloader entry.
        const pullupPin = pins.find((p) =>
            /^(~?RST|~?RESET|DQ|1WIRE|SDA|SCL)$/i.test(p.pinName) ||
            (esp8266Components.has(p.ref) && /^(GPIO|IO)[02]$/i.test(p.pinName)) ||
            /^(TC\d+_OUT|1WIRE)/i.test(bucket.netName)
        );
        if (pullupPin && !pins.some((p) => /^(R|RN)\d+/i.test(p.ref)) && !model.hasHierarchicalSheets) {
            violations.push({
                ruleId: 'SCH_LINT_018',
                severity: 'WARNING',
                ref: pullupPin.ref,
                x: pullupPin.wx,
                y: pullupPin.wy,
                message: `[SCH_LINT_018] Strapping/reset/open-drain pin ${pullupPin.ref}.${pullupPin.pinName} on "${bucket.netName}" has no pull-up resistor.`,
                remediation: `Add a 4.7k-10k pull-up resistor to the local logic rail.`,
            });
        }

        // Single-Pad TestPoint CT Winding Check (T* connected only to TP*)
        const ctPin = pins.find((p) => /^T\d+$/i.test(p.ref));
        const onlyTpPeer = pins.length === 2 && pins.some((p) => /^TP\d+$/i.test(p.ref));
        if (ctPin && onlyTpPeer) {
            violations.push({
                ruleId: 'SCH_LINT_018',
                severity: 'WARNING',
                ref: ctPin.ref,
                x: ctPin.wx,
                y: ctPin.wy,
                message: `[SCH_LINT_018] Transformer/CT winding ${ctPin.ref}.${ctPin.pinNumber} terminates only on a single-pad TestPoint without a burden resistor or return terminal.`,
                remediation: `Route ${ctPin.ref} through a proper 2-pin header/burden network or differential pair.`,
            });
        }
    }

    // 5. ERC-COMPONENT-SHORTED: 2-pin passive (R/C/L/D/LED) with both pins tied to the exact same net
    for (const sym of model.symbols) {
        if (sym.isPowerSymbol || sym.pins.length !== 2) continue;
        if (!/^(R|C|L|FB|D|LED)\d+$/i.test(sym.ref)) continue;
        const r1 = model.pinToNetRoot.get(`${sym.ref}.${sym.pins[0].pinNumber}`);
        const r2 = model.pinToNetRoot.get(`${sym.ref}.${sym.pins[1].pinNumber}`);
        if (r1 && r2 && r1 === r2) {
            const b = model.nets.get(r1);
            if (b && (b.pins.length >= 2 || b.labels.length > 0)) {
                violations.push({
                    ruleId: 'ERC-COMPONENT-SHORTED',
                    severity: 'ERROR',
                    ref: sym.ref,
                    x: sym.x,
                    y: sym.y,
                    message: `2-terminal component ${sym.ref} (${sym.value}) has both pins shorted together on net "${b.netName}".`,
                    remediation: `Remove the wire bridging ${sym.ref} pin 1 and pin 2.`,
                });
            }
        }
    }

    return violations;
}
